const { AppError } = require('../errors');

function validate(schema, source = 'body') {
  return (req, res, next) => {
    const result = schema.safeParse(req[source]);

    if (!result.success) {
      return next(new AppError(400, 'VALIDATION_ERROR', 'Request validation failed'));
    }

    req[source] = result.data;
    next();
  };
}

module.exports = validate;
