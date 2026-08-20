const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/index');
const { createCacheService } = require('../src/services/cacheService');

function createFakePrisma(initialTasks = []) {
  let nextId = Math.max(0, ...initialTasks.map((task) => task.id)) + 1;
  const tasks = initialTasks.map((task) => ({ ...task }));
  const calls = { findMany: 0, findUnique: 0, create: 0, update: 0, delete: 0 };

  return {
    calls,
    task: {
      async findMany() {
        calls.findMany += 1;
        return [...tasks].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      },
      async findUnique({ where: { id } }) {
        calls.findUnique += 1;
        return tasks.find((task) => task.id === id) || null;
      },
      async create({ data }) {
        calls.create += 1;
        const task = { id: nextId++, ...data, createdAt: new Date().toISOString() };
        tasks.push(task);
        return task;
      },
      async update({ where: { id }, data }) {
        calls.update += 1;
        const task = tasks.find((candidate) => candidate.id === id);
        if (!task) {
          const error = new Error('Record not found');
          error.code = 'P2025';
          throw error;
        }
        Object.assign(task, data);
        return task;
      },
      async delete({ where: { id } }) {
        calls.delete += 1;
        const index = tasks.findIndex((task) => task.id === id);
        if (index === -1) {
          const error = new Error('Record not found');
          error.code = 'P2025';
          throw error;
        }
        return tasks.splice(index, 1)[0];
      },
    },
  };
}

async function withServer(prisma, callback) {
  const server = createApp({ prisma }).listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    return await callback(baseUrl);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

async function request(baseUrl, path, options) {
  const response = await fetch(`${baseUrl}${path}`, {
    headers: { 'content-type': 'application/json' },
    ...options,
  });
  const body = response.status === 204 ? null : await response.json();
  return { response, body };
}

test('caches task lists and invalidates the list after create and delete', async () => {
  const prisma = createFakePrisma([
    { id: 1, title: 'First', description: 'One', price: 10, createdAt: '2026-01-01T00:00:00.000Z' },
  ]);

  await withServer(prisma, async (baseUrl) => {
    const first = await request(baseUrl, '/tasks');
    const second = await request(baseUrl, '/tasks');
    assert.equal(first.response.status, 200);
    assert.deepEqual(second.body, first.body);
    assert.equal(prisma.calls.findMany, 1);

    const created = await request(baseUrl, '/tasks', {
      method: 'POST',
      body: JSON.stringify({ title: 'Second', description: 'Two', price: '20' }),
    });
    assert.equal(created.response.status, 201);

    const afterCreate = await request(baseUrl, '/tasks');
    assert.equal(afterCreate.body.length, 2);
    assert.equal(prisma.calls.findMany, 2);

    const deleted = await request(baseUrl, `/tasks/${created.body.id}`, { method: 'DELETE' });
    assert.equal(deleted.response.status, 204);

    const afterDelete = await request(baseUrl, '/tasks');
    assert.equal(afterDelete.body.length, 1);
    assert.equal(prisma.calls.findMany, 3);
  });
});

test('does not cache missing tasks and invalidates detail cache after update', async () => {
  const prisma = createFakePrisma([
    { id: 1, title: 'Original', description: 'One', price: 10, createdAt: '2026-01-01T00:00:00.000Z' },
  ]);

  await withServer(prisma, async (baseUrl) => {
    const missingFirst = await request(baseUrl, '/tasks/999');
    const missingSecond = await request(baseUrl, '/tasks/999');
    assert.equal(missingFirst.response.status, 404);
    assert.equal(missingSecond.response.status, 404);
    assert.equal(prisma.calls.findUnique, 2);

    await request(baseUrl, '/tasks/1');
    const updated = await request(baseUrl, '/tasks/1', {
      method: 'PUT',
      body: JSON.stringify({ title: 'Updated' }),
    });
    assert.equal(updated.response.status, 200);

    const detail = await request(baseUrl, '/tasks/1');
    assert.equal(detail.body.title, 'Updated');
    assert.equal(prisma.calls.findUnique, 4);
  });
});

test('returns validation errors instead of touching the database', async () => {
  const prisma = createFakePrisma();

  await withServer(prisma, async (baseUrl) => {
    const invalid = await request(baseUrl, '/tasks', {
      method: 'POST',
      body: JSON.stringify({ title: '', description: 'Missing title', price: 'not-a-number' }),
    });
    assert.equal(invalid.response.status, 400);
    assert.equal(invalid.body.error, true);
    assert.equal(prisma.calls.create, 0);
  });
});

test('expires entries after the configured TTL', () => {
  let now = 1000;
  const cache = createCacheService({ ttlMs: 100, now: () => now });
  cache.set('tasks:list', ['task']);
  assert.deepEqual(cache.get('tasks:list'), ['task']);
  now = 1101;
  assert.equal(cache.get('tasks:list'), undefined);
  assert.equal(cache.size(), 0);
});
