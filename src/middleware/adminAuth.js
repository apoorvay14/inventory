const crypto = require('node:crypto');

function adminAuth(req, res, next) {
  const expectedKey = process.env.ADMIN_API_KEY;
  const providedKey = req.get('X-Admin-Key') || '';

  if (!expectedKey) {
    return res.status(401).json({
      error: { code: 'UNAUTHORIZED', message: 'Admin access is not configured' },
    });
  }

  const provided = Buffer.from(providedKey);
  const expected = Buffer.from(expectedKey);
  const isValid = provided.length === expected.length
    && crypto.timingSafeEqual(provided, expected);

  if (!isValid) {
    return res.status(401).json({
      error: { code: 'UNAUTHORIZED', message: 'Invalid admin key' },
    });
  }

  next();
}

module.exports = adminAuth;
