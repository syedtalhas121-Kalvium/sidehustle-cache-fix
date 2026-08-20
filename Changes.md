# Caching Reliability Fixes

## Summary

The original backend used a single global cache key for the task list, stored unresolved Prisma promises in the cache, cached missing task records, never expired entries, and did not invalidate cache entries after mutations. Its route handlers also swallowed errors, which left clients waiting indefinitely, and several endpoints returned generic success codes instead of communicating the operation result through HTTP status codes.

The implementation now keeps caching concerns in a dedicated service, uses namespaced keys, applies a configurable TTL, stores only resolved and valid values, invalidates affected entries after create, update, and delete operations, and forwards every asynchronous failure to centralized error middleware.

## Issues identified

| Area | Original behavior | Consequence |
| --- | --- | --- |
| List cache key | Every list request used `global_data_key`. | The key was opaque and made it easy for unrelated data to collide. |
| Detail cache keys | Detail keys were not managed by a service and were not consistently invalidated. | A deleted or updated task could continue to appear from memory. |
| Async handling | The list route cached the unresolved `findMany()` promise. | Consumers could receive an unresolved value and cache state depended on timing. |
| Missing records | `null` results from `findUnique()` were cached. | A temporary miss became a permanent cached miss until process restart. |
| Expiration | Cache entries had no TTL or cleanup path. | Memory usage grew without bound and stale data persisted indefinitely. |
| Mutation invalidation | POST and DELETE did not clear the list cache; DELETE did not clear the detail cache. | Read responses became inconsistent with the database. |
| Error handling | Catch blocks logged errors without calling `next(error)`. | Requests hung without a JSON response. |
| Validation and status codes | Input was passed directly to Prisma and POST/DELETE returned 200. | Invalid input could become a raw server error, while clients could not distinguish creation or no-content results. |

## Improvements implemented

### Dedicated cache service

`backend/src/services/cacheService.js` owns cache storage and exposes a small API: `get`, `set`, `delete`, `clear`, and `size`. Keys are namespaced as `tasks:list` and `task:<id>`, preventing accidental collisions and making invalidation explicit.

Each entry receives an expiration timestamp. The default TTL is 30 seconds and can be changed with `CACHE_TTL_MS`. Expired entries are removed on access and by a lightweight unreferenced cleanup timer, while `size()` performs a cleanup pass so expired entries do not remain counted in memory. The service exposes `destroy()` so graceful shutdown releases its timer and entries. `null` and `undefined` values are never stored.

### Correct read flow

The API now awaits Prisma before writing to the cache. The list endpoint caches only arrays returned by `findMany()`. The detail endpoint returns a 404 for a missing task and does not cache the miss. Cached values are returned with the same successful response shape as database values.

### Mutation invalidation

POST invalidates `tasks:list` after a successful create. PUT invalidates both `tasks:list` and `task:<id>` after a successful update. DELETE invalidates both keys after the database deletion succeeds. This ordering ensures that a failed mutation does not discard a valid cached response.

### Validation and error handling

Create and update payloads are validated before Prisma is called. IDs must be positive integers, titles and descriptions must be non-empty strings, and prices must be finite non-negative numbers. All async route failures call `next(error)`, and `errorHandler` maps validation errors, Prisma `P2025` missing-record errors, unique-constraint errors, and unexpected failures to predictable JSON responses.

### HTTP contracts

| Operation | Response |
| --- | --- |
| `GET /tasks` | `200 OK` with an array |
| `GET /tasks/:id` | `200 OK` with a task, or `404 Not Found` |
| `POST /tasks` | `201 Created` with the created task |
| `PUT /tasks/:id` | `200 OK` with the updated task |
| `DELETE /tasks/:id` | `204 No Content` |
| Invalid payload or ID | `400 Bad Request` |
| Unexpected failure | `500 Internal Server Error` with a safe message |

## Verification

The backend includes a dependency-free Node test suite in `backend/test/app.test.js`. It verifies list cache hits, list invalidation after create and delete, detail invalidation after update, non-caching of missing tasks, validation before database access, and TTL expiry. The final run completed with **4 passing tests and 0 failures** using `npm test`.

The frontend contract remains compatible with the existing React application: it continues to read `GET /tasks`, create through `POST /tasks`, and refresh after a successful `204 No Content` delete.
