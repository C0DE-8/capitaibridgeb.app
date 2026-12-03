const crypto = require('crypto');

function transactionReference(id) {
  const numericId = Number(id);
  if (!Number.isSafeInteger(numericId) || numericId <= 0) return null;

  const secret = process.env.TRANSACTION_REFERENCE_SECRET || process.env.JWT_SECRET;
  if (!secret) {
    throw new Error('TRANSACTION_REFERENCE_SECRET or JWT_SECRET must be configured');
  }

  return crypto
    .createHmac('sha256', secret)
    .update(`transaction:${numericId}`)
    .digest('hex')
    .slice(0, 16)
    .toUpperCase();
}

module.exports = transactionReference;
