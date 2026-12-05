/** Decode the base64 master key from env (validated to 32 bytes at boot). */
export function encodeMasterKey(b64: string): Buffer {
  const key = Buffer.from(b64, 'base64');
  if (key.length !== 32) throw new Error('NACRE_MASTER_KEY must decode to 32 bytes');
  return key;
}
