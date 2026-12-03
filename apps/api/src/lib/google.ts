import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";
import { z } from "zod";

export const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
export const GOOGLE_JWKS_URL = "https://www.googleapis.com/oauth2/v3/certs";

export interface GoogleClaims {
  sub: string;
  email?: string;
  email_verified?: boolean;
  name?: string;
  picture?: string;
  nonce?: string;
}

export interface GoogleOptions {
  clientId: string;
  clientSecret: string;
  /** Browser-visible API base (e.g. https://site.vercel.app/api); the redirect_uri is built from it. */
  publicApiUrl: string;
  /** Exchanges the authorization code for an ID token. Injectable so tests never hit Google. */
  exchangeCode?: (args: { code: string; codeVerifier: string; redirectUri: string }) => Promise<string>;
  /** Verifies the ID token (signature, aud, iss, exp) and returns its claims. Injectable. */
  verifyIdToken?: (idToken: string) => Promise<GoogleClaims>;
}

export function createGoogleVerifier(clientId: string, keys: JWTVerifyGetKey = createRemoteJWKSet(new URL(GOOGLE_JWKS_URL))) {
  return async (idToken: string): Promise<GoogleClaims> => {
    const { payload } = await jwtVerify(idToken, keys, {
      audience: clientId,
      issuer: ["https://accounts.google.com", "accounts.google.com"],
    });
    return payload as unknown as GoogleClaims;
  };
}

const tokenResponse = z.object({ id_token: z.string().min(1) });

export function createCodeExchanger(clientId: string, clientSecret: string): NonNullable<GoogleOptions["exchangeCode"]> {
  return async ({ code, codeVerifier, redirectUri }) => {
    const res = await fetch(GOOGLE_TOKEN_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code,
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: redirectUri,
        grant_type: "authorization_code",
        code_verifier: codeVerifier,
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`Google token endpoint answered ${res.status}`);
    return tokenResponse.parse(await res.json()).id_token;
  };
}
