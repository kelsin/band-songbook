import type { AuthProvider } from "./auth";
import type { ProvidersEnv } from "./config";
import { discordProvider, githubProvider } from "./oauth";
import { googleProvider, openIdProvider } from "./oidc";

/** The configured providers, in the order their buttons are shown. */
export function createProviders(env: ProvidersEnv): AuthProvider[] {
  const list: AuthProvider[] = [];
  if (env.github) list.push(githubProvider(env.github));
  if (env.discord) list.push(discordProvider(env.discord));
  if (env.google) list.push(googleProvider(env.google));
  if (env.oidc) list.push(openIdProvider(env.oidc));
  return list;
}
