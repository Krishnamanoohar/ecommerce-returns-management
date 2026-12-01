import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

export function hashPassword(
  password: string,
  salt = randomBytes(16).toString("hex"),
) {
  return salt + ":" + scryptSync(password, salt, 64).toString("hex");
}

export function verifyPassword(password: string, hash: string) {
  return timingSafeEqual(
    Buffer.from(hashPassword(password, hash.split(":")[0])),
    Buffer.from(hash),
  );
}
