/**
 * Posts to Discord through a channel's webhook address.
 *
 * The address is itself the credential, and fetch puts it in its error
 * messages, so an error from here never repeats what fetch said.
 */

import type { DeliveryResult, Notification, NotificationFile } from "../notifications.ts";
import type { FetchLike } from "./http.ts";

/** Discord refuses a longer message. */
const MAX_LENGTH = 2000;
const SUPPRESS_EMBEDS = 1 << 2;
const TIMEOUT_MS = 10_000;

export interface DiscordNotifierOptions {
  /** Looks up a channel's webhook address; null when none is saved. */
  webhookUrl: (channel: string) => Promise<string | null>;
  fetch?: FetchLike;
}

export class DiscordNotifier {
  readonly #webhookUrl: DiscordNotifierOptions["webhookUrl"];
  readonly #fetch: FetchLike;

  constructor(options: DiscordNotifierOptions) {
    this.#webhookUrl = options.webhookUrl;
    this.#fetch = options.fetch ?? ((i, init) => globalThis.fetch(i, init));
  }

  async send(notification: Notification): Promise<DeliveryResult> {
    const { channel } = notification.target;
    let url: string | null;
    try {
      url = await this.#webhookUrl(channel);
    } catch {
      return failed(`could not look up the #${channel} address`);
    }
    if (!url) return failed(`no address saved for #${channel}`);

    const text = [`**${notification.title}**`, notification.body, notification.url]
      .filter(Boolean).join("\n");
    const message = JSON.stringify({
      content: text.length > MAX_LENGTH ? `${text.slice(0, MAX_LENGTH - 1)}…` : text,
      flags: SUPPRESS_EMBEDS,
      // Text from commits and logs must never ping anyone.
      allowed_mentions: { parse: [] },
    });
    try {
      const response = await this.#fetch(`${url}?wait=true`, {
        method: "POST",
        ...(notification.file
          ? { body: withFile(message, notification.file) }
          : { headers: { "content-type": "application/json" }, body: message }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!response.ok) return failed(`Discord answered ${response.status}`);
      const { id } = (await response.json()) as { id?: string };
      return { delivered: true, externalId: id ?? null, error: null };
    } catch {
      return failed("could not reach Discord");
    }
  }
}

function withFile(message: string, file: NotificationFile): FormData {
  const form = new FormData();
  form.append("payload_json", message);
  form.append("files[0]", new Blob([file.bytes as BlobPart], { type: file.type }), file.name);
  return form;
}

function failed(error: string): DeliveryResult {
  return { delivered: false, externalId: null, error };
}
