import 'dotenv/config';
import { decryptText } from './messageCrypto.js';

const input = process.argv[2];

if (!input) {
  console.log('Usage: npm run decrypt -- "enc:v1:..."');
  process.exit(1);
}

console.log('Encrypted:', input);
console.log('Decrypted:', decryptText(input));
