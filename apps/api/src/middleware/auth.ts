import type { NextFunction, Request, Response } from "express";
import type { UserRole } from "@krikbuzz/shared";
import { verifyAuthToken, type AuthTokenPayload } from "../auth/jwt.js";

declare global {
  namespace Express {
    interface Request {
      user?: AuthTokenPayload;
    }
  }
}

function extractBearerToken(header: string | undefined): string | null {
  if (!header) return null;
  const parts = header.split(" ");
  if (parts.length !== 2 || parts[0].toLowerCase() !== "bearer") {
    return null;
  }
  const token = parts[1].trim();
  return token.length > 0 ? token : null;
}

export function createAuthMiddleware(jwtSecret: string) {
  const requireAuth = (req: Request, res: Response, next: NextFunction): void => {
    const token = extractBearerToken(req.headers.authorization);
    if (!token) {
      res.status(401).json({ error: "Missing or invalid Authorization Bearer token" });
      return;
    }
    try {
      req.user = verifyAuthToken(token, jwtSecret);
      next();
    } catch {
      res.status(401).json({ error: "Invalid or expired token" });
    }
  };

  const requireRole =
    (role: UserRole) =>
    (req: Request, res: Response, next: NextFunction): void => {
      if (!req.user) {
        res.status(401).json({ error: "Authentication required" });
        return;
      }
      if (req.user.role !== role) {
        res.status(403).json({ error: `Forbidden: ${role} role required` });
        return;
      }
      next();
    };

  return { requireAuth, requireRole };
}
