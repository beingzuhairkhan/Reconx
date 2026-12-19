import { createHash, randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { Request, Response } from "express";
import { ForbiddenException, Injectable, UnauthorizedException } from "@nestjs/common";
import { mongo } from "mongoose";
import { config } from "../../../../packages/config/src/env";
import { collections, Role, transaction, User } from "../database/database.service";

const accessAge = 900;
const refreshAge = 7 * 86_400;
const cookies = { httpOnly: true, secure: config.NODE_ENV === "production", sameSite: "lax", path: "/" } as const;
const tokenHash = (value: string) => createHash("sha256").update(value).digest("hex");
export type Principal = { id: string; email: string; role: Role };

export async function bootstrapUsers() {
  const { users } = await collections();
  const candidates = [
    { email: config.ADMIN_EMAIL, password: config.ADMIN_PASSWORD, role: "admin" },
    { email: config.ANALYST_EMAIL, password: config.ANALYST_PASSWORD, role: "analyst" },
  ] as const;
  for (const { email, password, role } of candidates) {
    if (!email || !password) continue;
    const normalized = email.toLowerCase();
    if (await users.findOne({ email: normalized })) continue;
    if (Buffer.byteLength(password) > 72) throw new Error("Bootstrap password exceeds bcrypt byte limit");
    await users.updateOne({ email: normalized }, { $setOnInsert: {
      _id: randomUUID(), email: normalized, role, createdAt: new Date(), passwordHash: await bcrypt.hash(password, 12),
    } }, { upsert: true });
  }
}

function verifyToken(token: unknown, secret: string, purpose: string) {
  if (typeof token !== "string") throw new UnauthorizedException("Authentication required");
  try {
    const claims = jwt.verify(token, secret, { algorithms: ["HS256"], issuer: "reconx", audience: purpose });
    if (typeof claims === "string" || !claims.sub) throw new Error("Missing subject");
    return claims;
  } catch {
    throw new UnauthorizedException("Session expired or invalid");
  }
}

export async function principal(req: Request, admin = false): Promise<Principal> {
  const bearer = req.headers.authorization?.match(/^Bearer (\S+)$/i)?.[1];
  const claims = verifyToken(bearer ?? req.cookies.rx_access, config.JWT_SECRET, "access");
  const { users } = await collections();
  const user = await users.findOne({ _id: claims.sub });
  if (!user) throw new UnauthorizedException("User is unavailable");
  if (admin && user.role !== "admin") throw new ForbiddenException("Administrator role required");
  return { id: user._id, email: user.email, role: user.role };
}

export function requireOrigin(req: Request) {
  if (req.headers.origin && req.headers.origin !== new URL(config.WEB_URL).origin) throw new ForbiddenException("Unexpected request origin");
  if (req.headers["sec-fetch-site"] === "cross-site") throw new ForbiddenException("Cross-site mutation is disabled");
}

async function issue(user: User, session?: mongo.ClientSession) {
  const { sessions } = await collections();
  const common = { subject: user._id, issuer: "reconx", algorithm: "HS256" } as const;
  const access = jwt.sign({}, config.JWT_SECRET, { ...common, audience: "access", expiresIn: accessAge });
  const refresh = jwt.sign({}, config.JWT_REFRESH_SECRET, { ...common, audience: "refresh", expiresIn: refreshAge, jwtid: randomUUID() });
  await sessions.insertOne({ _id: tokenHash(refresh), userId: user._id, expires: new Date(Date.now() + refreshAge * 1000) }, { session });
  return { access, refresh, user: { id: user._id, email: user.email, role: user.role } };
}

function setSession(res: Response, { access, refresh, user }: Awaited<ReturnType<typeof issue>>) {
  res.cookie("rx_access", access, { ...cookies, maxAge: accessAge * 1000 });
  res.cookie("rx_refresh", refresh, { ...cookies, maxAge: refreshAge * 1000 });
  return user;
}

const dummyHash = bcrypt.hash("reconx-credential-timing-placeholder", 12);

export async function login(email: string, password: string, res: Response) {
  const { users } = await collections();
  const user = await users.findOne({ email: email.toLowerCase() });
  const matches = await bcrypt.compare(password, user?.passwordHash ?? await dummyHash);
  if (!user || !matches || Buffer.byteLength(password) > 72) throw new UnauthorizedException("Invalid email or password");
  return setSession(res, await issue(user));
}

export async function refresh(req: Request, res: Response) {
  const token = req.cookies.rx_refresh;
  const claims = verifyToken(token, config.JWT_REFRESH_SECRET, "refresh");
  const { users, sessions } = await collections();
  const replacement = await transaction(async session => {
    const prior = await sessions.findOneAndDelete({ _id: tokenHash(token), userId: claims.sub, expires: { $gt: new Date() } }, { session });
    if (!prior) throw new UnauthorizedException("Refresh token has expired or was already used");
    const user = await users.findOne({ _id: prior.userId }, { session });
    if (!user) throw new UnauthorizedException("User is unavailable");
    return issue(user, session);
  });
  return setSession(res, replacement);
}

export async function logout(req: Request, res: Response) {
  if (typeof req.cookies.rx_refresh === "string") {
    const { sessions } = await collections();
    await sessions.deleteOne({ _id: tokenHash(req.cookies.rx_refresh) });
  }
  res.clearCookie("rx_access", cookies);
  res.clearCookie("rx_refresh", cookies);
  return { signedOut: true };
}

@Injectable()
export class AuthOperations {
  login(email: string, password: string, res: Response) { return login(email, password, res); }
  refresh(req: Request, res: Response) { return refresh(req, res); }
  logout(req: Request, res: Response) { return logout(req, res); }
}
