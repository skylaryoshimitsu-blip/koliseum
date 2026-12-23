/**
 * Posts to Discord through a channel's webhook address, or as the Koliseum bot
 * when the message has a button: Discord only passes on taps for a bot's own.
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
const API = "https://discord.com/api/v10";

export interface DiscordNotifierOptions {
  /** Looks up a channel's webhook address; null when none is saved. */
  webhookUrl: (channel: string) => Promise<string | null>;
  /** The bot's token and the channel it posts to; null when not saved. */
  bot?: () => Promise<{ token: string; channelId: string } | null>;
  fetch?: FetchLike;
}

export class DiscordNotifier {
  readonly #webhookUrl: DiscordNotifierOptions["webhookUrl"];
  readonly #bot: DiscordNotifierOptions["bot"];
  readonly #fetch: FetchLike;

  constructor(options: DiscordNotifierOptions) {
    this.#webhookUrl = options.webhookUrl;
    this.#bot = options.bot;
    this.#fetch = options.fetch ?? ((i, init) => globalThis.fetch(i, init));
  }

  async send(notification: Notification): Promise<DeliveryResult> {
    const { channel } = notification.target;
    const { button } = notification;
    let url: string | null;
    let headers: Record<string, string> = {};
    try {
      if (button) {
        const bot = await this.#bot?.();
        url = bot ? `${API}/channels/${bot.channelId}/messages` : null;
        if (bot) headers = { authorization: `Bot ${bot.token}` };
      } else {
        const webhook = await this.#webhookUrl(channel);
        url = webhook && `${webhook}?wait=true`;
      }
    } catch {
      return failed(`could not look up the #${channel} address`);
    }
    if (!url) return failed(button ? "the bot is not set up" : `no address saved for #${channel}`);

    const text = [`**${notification.title}**`, notification.body, notification.url]
      .filter(Boolean).join("\n");
    const message = JSON.stringify({
      content: text.length > MAX_LENGTH ? `${text.slice(0, MAX_LENGTH - 1)}…` : text,
      flags: SUPPRESS_EMBEDS,
      // Text from commits and logs must never ping anyone.
      allowed_mentions: { parse: [] },
      ...(button ? {
        components: [{ type: 1, components: [{ type: 2, style: 1, label: button.label, custom_id: button.id }] }],
      } : {}),
    });
    try {
      const response = await this.#fetch(url, {
        method: "POST",
        ...(notification.file
          ? { headers, body: withFile(message, notification.file) }
          : { headers: { ...headers, "content-type": "application/json" }, body: message }),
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
