import jwt, { type SignOptions } from "jsonwebtoken";
import type { PublicUser, UserRole } from "@krikbuzz/shared";

export interface AuthTokenPayload {
  sub: string;
  email: string;
  name: string;
  role: UserRole;
}

export function signAuthToken(
  user: Pick<PublicUser, "id" | "email" | "name" | "role">,
  secret: string,
  expiresIn: string
): string {
  const payload: AuthTokenPayload = {
    sub: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
  };
  return jwt.sign(payload, secret, {
    expiresIn: expiresIn as SignOptions["expiresIn"],
  });
}

export function verifyAuthToken(
  token: string,
  secret: string
): AuthTokenPayload {
  const decoded = jwt.verify(token, secret);
  if (typeof decoded === "string" || !decoded.sub || !decoded.role) {
    throw new Error("Invalid token payload");
  }
  return decoded as unknown as AuthTokenPayload;
}
