import crypto from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import type { PublicUser } from "@krikbuzz/shared";
import { signAuthToken } from "../auth/jwt.js";
import { hashPassword, verifyPassword } from "../auth/password.js";
import { DuplicateEmailError, type Store, type UserRecord } from "../db/index.js";
import { createAuthMiddleware } from "../middleware/auth.js";

const SignupSchema = z.object({
  email: z.string().trim().email("Valid email is required"),
  password: z.string().min(6, "Password must be at least 6 characters"),
  name: z.string().trim().min(1, "Name is required").max(80),
});

const LoginSchema = z.object({
  email: z.string().trim().email("Valid email is required"),
  password: z.string().min(1, "Password is required"),
});

function toPublicUser(record: UserRecord): PublicUser {
  return {
    id: record.id,
    email: record.email,
    name: record.name,
    role: record.role,
    createdAt: record.createdAt,
  };
}

export function createAuthRouter(options: {
  store: Store;
  jwtSecret: string;
  jwtExpiresIn: string;
}): Router {
  const { store, jwtSecret, jwtExpiresIn } = options;
  const router = Router();
  const { requireAuth } = createAuthMiddleware(jwtSecret);

  router.post("/signup", async (req, res, next) => {
    try {
      const parsed = SignupSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: "Invalid signup payload",
          details: parsed.error.flatten().fieldErrors,
        });
        return;
      }

      const passwordHash = await hashPassword(parsed.data.password);
      // Public signup always assigns the 'fan' role; admin accounts are seeded/provisioned server-side.
      const userRecord = await store.createUser({
        id: crypto.randomUUID(),
        email: parsed.data.email,
        passwordHash,
        name: parsed.data.name,
        role: "fan",
      });

      const user = toPublicUser(userRecord);
      const token = signAuthToken(user, jwtSecret, jwtExpiresIn);
      res.status(201).json({ token, user });
    } catch (err) {
      if (err instanceof DuplicateEmailError) {
        res.status(409).json({ error: "An account with this email already exists" });
        return;
      }
      next(err);
    }
  });

  router.post("/login", async (req, res, next) => {
    try {
      const parsed = LoginSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: "Invalid login payload",
          details: parsed.error.flatten().fieldErrors,
        });
        return;
      }

      const userRecord = await store.findUserByEmail(parsed.data.email);
      if (!userRecord) {
        res.status(401).json({ error: "Invalid email or password" });
        return;
      }

      const ok = await verifyPassword(parsed.data.password, userRecord.passwordHash);
      if (!ok) {
        res.status(401).json({ error: "Invalid email or password" });
        return;
      }

      const user = toPublicUser(userRecord);
      const token = signAuthToken(user, jwtSecret, jwtExpiresIn);
      res.json({ token, user });
    } catch (err) {
      next(err);
    }
  });

  router.get("/me", requireAuth, async (req, res, next) => {
    try {
      const record = await store.findUserById(req.user!.sub);
      if (!record) {
        res.status(404).json({ error: "User not found" });
        return;
      }
      res.json({ user: toPublicUser(record) });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
