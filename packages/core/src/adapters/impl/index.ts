/** Concrete, read-only provider adapters. */

export { GitHubAdapter } from "./github.ts";
export { VercelAdapter, type VercelAdapterOptions } from "./vercel.ts";
export { SupabaseAdapter, advisorSeverity } from "./supabase.ts";
export { DiscordNotifier, type DiscordNotifierOptions } from "./discord.ts";
export {
  HttpClient,
  AdapterAuthError,
  AdapterRateLimitError,
  AdapterHttpError,
  isRateLimited,
  retryDelayMs,
  type FetchLike,
  type HttpClientOptions,
} from "./http.ts";
