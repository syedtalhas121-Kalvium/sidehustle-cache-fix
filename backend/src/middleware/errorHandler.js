function errorHandler(error, req, res, next) {
  if (res.headersSent) return next(error);

  let statusCode = error.statusCode || 500;
  let message = error.message || 'Internal server error';

  if (error.code === 'P2025') {
    statusCode = 404;
    message = 'Task not found';
  } else if (error.code === 'P2002') {
    statusCode = 409;
    message = 'A task with the same unique value already exists';
  }

  if (statusCode >= 500) {
    console.error(error);
    message = 'Internal server error';
  }

  return res.status(statusCode).json({
    error: true,
    message,
  });
}

module.exports = { errorHandler };
