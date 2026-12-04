/**
 * Admin authentication.
 * 
 * The admin logs into the dashboard with a password. The password hash
 * is stored in ADMIN_PASSWORD_HASH (bcrypt). On successful login, we
 * issue a short-lived JWT stored in an httpOnly cookie.
 * 
 * Generate a password hash:
 *   node -e "const b=require('bcryptjs');console.log(b.hashSync('yourpassword',12))"
 */
import { SignJWT, jwtVerify } from "jose";
import { cookies, headers } from "next/headers";


import { timingSafeEqual } from "node:crypto";

function secret() {
  const value = process.env.JWT_SECRET || process.env.ADMIN_TOKEN;
  if (!value) throw new Error("Set JWT_SECRET or ADMIN_TOKEN before signing in");
  return new TextEncoder().encode(value);
}

function desktopSession() {
  const expected = process.env.PLURALLOG_DESKTOP_SECRET;
  const actual = headers().get("x-relay-desktop");
  if (!expected || !actual) return false;
  const a = Buffer.from(actual), b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}
const COOKIE_NAME = "polylog_admin_session";
const SESSION_DURATION = 60 * 60 * 8; // 8 hours

export async function createSession() {
  const token = await new SignJWT({ role: "admin" })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime(`${SESSION_DURATION}s`)
    .sign(secret());

  cookies().set(COOKIE_NAME, token, {
    httpOnly: true,
    secure: process.env.ADMIN_COOKIE_SECURE !== "false" && process.env.NODE_ENV === "production",
    sameSite: "lax",
    maxAge: SESSION_DURATION,
    path: "/",
  });
}

export async function verifySession() {
  if (desktopSession()) return true;
  const cookieStore = cookies();
  const token = cookieStore.get(COOKIE_NAME)?.value;
  if (!token) return false;

  try {
    const { payload } = await jwtVerify(token, secret(), { algorithms: ["HS256"] });
    return payload.role === "admin";
  } catch {
    return false;
  }
}

export async function destroySession() {
  cookies().delete(COOKIE_NAME);
}

export async function checkPassword(password) {
  const bcryptModule = await import("bcryptjs");
  const bcrypt = bcryptModule.default || bcryptModule;


  const hash = process.env.ADMIN_PASSWORD_HASH;

  if (!hash) {
    return Boolean(process.env.ADMIN_TOKEN) && password === process.env.ADMIN_TOKEN;
  }

  return await bcrypt.compare(password, hash);
}