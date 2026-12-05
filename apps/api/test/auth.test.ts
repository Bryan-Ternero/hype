import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { registerUser, setup } from "./helpers.js";

let ctx: Awaited<ReturnType<typeof setup>>;
beforeEach(async () => { ctx = await setup(); });
afterEach(async () => { await ctx.app.close(); await ctx.client.close(); });

const countUsers = async () => (await ctx.client.query<{ n: number }>("select count(*)::int as n from users")).rows[0].n;

describe("auth", () => {
  it("registers a user, sets an httpOnly session cookie and never returns the hash", async () => {
    const { res } = await registerUser(ctx.app);
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.user.email).toBe("ana@example.com");
    expect(body.user).not.toHaveProperty("passwordHash");
    const cookie = res.cookies.find((c) => c.name === "hype_session");
    expect(cookie?.httpOnly).toBe(true);
    expect(cookie?.sameSite).toBe("Lax");
    const stored = await ctx.client.query<{ password_hash: string }>("select password_hash from users");
    expect(stored.rows[0].password_hash).not.toBe("supersecret1");
  });

  it("normalizes email case and rejects duplicates with 409 without creating a user", async () => {
    await registerUser(ctx.app, "Ana@Example.com");
    const { res } = await registerUser(ctx.app, "ana@example.com");
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: "Email already registered" });
    expect(await countUsers()).toBe(1);
  });

  it("rejects invalid input with 400 and stores nothing", async () => {
    const res = await ctx.app.inject({ method: "POST", url: "/auth/register", payload: { email: "nope", password: "short" } });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe("Invalid input");
    expect(await countUsers()).toBe(0);
  });

  it("logs in with correct credentials and returns the same error for wrong email or password", async () => {
    await registerUser(ctx.app);
    const ok = await ctx.app.inject({ method: "POST", url: "/auth/login", payload: { email: "ANA@example.com", password: "supersecret1" } });
    expect(ok.statusCode).toBe(200);
    expect(ok.cookies.some((c) => c.name === "hype_session")).toBe(true);
    for (const payload of [{ email: "ana@example.com", password: "wrongpass1" }, { email: "x@example.com", password: "supersecret1" }]) {
      const bad = await ctx.app.inject({ method: "POST", url: "/auth/login", payload });
      expect(bad.statusCode).toBe(401);
      expect(bad.json()).toEqual({ error: "Invalid email or password" });
    }
  });

  it("returns the current user for /auth/me and 401 without or with a forged session", async () => {
    const { cookie } = await registerUser(ctx.app);
    const me = await ctx.app.inject({ method: "GET", url: "/auth/me", headers: { cookie } });
    expect(me.statusCode).toBe(200);
    expect(me.json().user.email).toBe("ana@example.com");
    expect((await ctx.app.inject({ method: "GET", url: "/auth/me" })).statusCode).toBe(401);
    const forged = await ctx.app.inject({ method: "GET", url: "/auth/me", headers: { cookie: "hype_session=abc.def.ghi" } });
    expect(forged.statusCode).toBe(401);
    expect(forged.json()).toEqual({ error: "Unauthorized" });
  });

  it("logout clears the cookie", async () => {
    const { cookie } = await registerUser(ctx.app);
    const res = await ctx.app.inject({ method: "POST", url: "/auth/logout", headers: { cookie } });
    expect(res.statusCode).toBe(204);
    const cleared = res.cookies.find((c) => c.name === "hype_session");
    expect(cleared?.value).toBe("");
  });

  it("users without a password hash (legacy Google-only accounts) get the generic 401 and never log in", async () => {
    await ctx.client.query("insert into users (email, password_hash) values ('legacy@example.com', null)");
    const gone = await ctx.app.inject({ method: "POST", url: "/auth/login", payload: { email: "nobody@example.com", password: "supersecret1" } });
    for (const password of ["supersecret1", "dummy-password-for-timing", "12345678"]) {
      const res = await ctx.app.inject({ method: "POST", url: "/auth/login", payload: { email: "legacy@example.com", password } });
      expect(res.statusCode).toBe(401);
      expect(res.json()).toEqual({ error: "Invalid email or password" });
      expect(res.cookies.some((c) => c.name === "hype_session")).toBe(false);
    }
    expect(gone.json()).toEqual({ error: "Invalid email or password" });
  });

  it("has no Google login: routes are 404 and the users table has no google columns", async () => {
    for (const url of ["/auth/google", "/auth/google/callback?code=a&state=b"]) {
      const res = await ctx.app.inject({ method: "GET", url });
      expect(res.statusCode).toBe(404);
    }
    const cols = await ctx.client.query<{ column_name: string }>("select column_name from information_schema.columns where table_name = 'users'");
    expect(cols.rows.map((r) => r.column_name).sort()).toEqual(["created_at", "email", "id", "password_hash"]);
  });
});
