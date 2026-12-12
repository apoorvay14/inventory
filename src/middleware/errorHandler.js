const { AppError } = require('../errors');

function errorHandler(error, req, res, next) {
  if (res.headersSent) {
    return next(error);
  }

  if (error instanceof AppError) {
    if (error.status >= 500) req.log.error({ err: error }, 'Request failed');
    return res.status(error.status).json({
      error: { code: error.code, message: error.message },
    });
  }

  if (error.type === 'entity.parse.failed' || error.type === 'entity.too.large') {
    return res.status(400).json({
      error: { code: 'VALIDATION_ERROR', message: 'Request body is invalid or too large' },
    });
  }

  req.log.error({ err: error }, 'Unhandled request error');
  res.status(500).json({
    error: { code: 'INTERNAL', message: 'An unexpected error occurred' },
  });
}

module.exports = errorHandler;
