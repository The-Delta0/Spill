// Usage: npm run hash-password -- "your new password"
// Paste the output into ADMIN_PASSWORD_HASH in your .env / hosting dashboard.
const { hashPassword } = require('../lib/security');
const pw = process.argv[2];
if (!pw) { console.error('Usage: npm run hash-password -- "your password"'); process.exit(1); }
console.log(hashPassword(pw));
process.exit(0);
