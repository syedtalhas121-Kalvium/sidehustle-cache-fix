require('dotenv').config();

const express = require('express');
const cors = require('cors');
const { PrismaClient } = require('@prisma/client');
const { createCacheService } = require('./services/cacheService');
const { AppError } = require('./utils/AppError');
const { errorHandler } = require('./middleware/errorHandler');

const DEFAULT_PORT = Number(process.env.PORT) || 5000;

function parseTaskId(value) {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new AppError('Task id must be a positive integer', 400);
  }
  return id;
}

function parseCreateTask(body = {}) {
  const title = typeof body.title === 'string' ? body.title.trim() : '';
  const description = typeof body.description === 'string' ? body.description.trim() : '';
  const price = Number(body.price);

  if (!title || !description || !Number.isFinite(price) || price < 0) {
    throw new AppError('Title, description, and a non-negative numeric price are required', 400);
  }

  return { title, description, price };
}

function parseUpdateTask(body = {}) {
  const data = {};

  if (body.title !== undefined) {
    if (typeof body.title !== 'string' || !body.title.trim()) {
      throw new AppError('Title must be a non-empty string', 400);
    }
    data.title = body.title.trim();
  }

  if (body.description !== undefined) {
    if (typeof body.description !== 'string' || !body.description.trim()) {
      throw new AppError('Description must be a non-empty string', 400);
    }
    data.description = body.description.trim();
  }

  if (body.price !== undefined) {
    const price = Number(body.price);
    if (!Number.isFinite(price) || price < 0) {
      throw new AppError('Price must be a non-negative number', 400);
    }
    data.price = price;
  }

  if (Object.keys(data).length === 0) {
    throw new AppError('At least one task field is required for an update', 400);
  }

  return data;
}

function createApp({ prisma = new PrismaClient(), cache = createCacheService() } = {}) {
  const app = express();
  const frontendOrigin = process.env.FRONTEND_ORIGIN;

  app.use(cors(frontendOrigin ? { origin: frontendOrigin } : undefined));
  app.use(express.json());

  app.get('/health', (req, res) => {
    res.status(200).json({ status: 'ok' });
  });

  app.get('/tasks', async (req, res, next) => {
    try {
      const cachedTasks = cache.get(cache.keys.tasksList());
      if (cachedTasks !== undefined) {
        return res.status(200).json(cachedTasks);
      }

      const tasks = await prisma.task.findMany({ orderBy: { createdAt: 'desc' } });
      if (Array.isArray(tasks)) {
        cache.set(cache.keys.tasksList(), tasks);
      }
      return res.status(200).json(tasks);
    } catch (error) {
      return next(error);
    }
  });

  app.get('/tasks/:id', async (req, res, next) => {
    try {
      const id = parseTaskId(req.params.id);
      const cacheKey = cache.keys.task(id);
      const cachedTask = cache.get(cacheKey);

      if (cachedTask !== undefined) {
        return res.status(200).json(cachedTask);
      }

      const task = await prisma.task.findUnique({ where: { id } });
      if (!task) {
        throw new AppError('Task not found', 404);
      }

      cache.set(cacheKey, task);
      return res.status(200).json(task);
    } catch (error) {
      return next(error);
    }
  });

  app.post('/tasks', async (req, res, next) => {
    try {
      const data = parseCreateTask(req.body);
      const newTask = await prisma.task.create({ data });
      cache.delete(cache.keys.tasksList());
      return res.status(201).json(newTask);
    } catch (error) {
      return next(error);
    }
  });

  app.put('/tasks/:id', async (req, res, next) => {
    try {
      const id = parseTaskId(req.params.id);
      const data = parseUpdateTask(req.body);
      const updatedTask = await prisma.task.update({ where: { id }, data });
      cache.delete(cache.keys.tasksList());
      cache.delete(cache.keys.task(id));
      return res.status(200).json(updatedTask);
    } catch (error) {
      return next(error);
    }
  });

  app.delete('/tasks/:id', async (req, res, next) => {
    try {
      const id = parseTaskId(req.params.id);
      await prisma.task.delete({ where: { id } });
      cache.delete(cache.keys.tasksList());
      cache.delete(cache.keys.task(id));
      return res.status(204).send();
    } catch (error) {
      return next(error);
    }
  });

  app.use((req, res, next) => next(new AppError(`Route not found: ${req.method} ${req.path}`, 404)));
  app.use(errorHandler);

  return app;
}

if (require.main === module) {
  const prisma = new PrismaClient();
  const cache = createCacheService();
  const app = createApp({ prisma, cache });
  const server = app.listen(DEFAULT_PORT, () => {
    console.log(`Server running on http://localhost:${DEFAULT_PORT}`);
  });

  const shutdown = async () => {
    server.close(async () => {
      cache.destroy?.();
      await prisma.$disconnect();
      process.exit(0);
    });
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

module.exports = { createApp, parseCreateTask, parseUpdateTask, parseTaskId };
