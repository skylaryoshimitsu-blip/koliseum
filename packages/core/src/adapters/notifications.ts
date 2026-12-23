/**
 * Layer: notifications.
 *
 * Outbound messages about health changes and digests.
 * Interface only.
 */

import type { Health, Severity } from "../types.ts";

export interface NotificationTarget {
  /** Logical channel name, resolved to a destination by the implementation. */
  channel: string;
}

export interface NotificationFile {
  name: string;
  type: string;
  bytes: Uint8Array;
}

/** A button whose tap reaches the discord-interactions function. */
export interface NotificationButton {
  label: string;
  id: string;
}

export interface Notification {
  target: NotificationTarget;
  severity: Severity;
  title: string;
  body: string;
  url: string | null;
  file?: NotificationFile;
  button?: NotificationButton;
}

export interface HealthChangeNotification extends Notification {
  projectName: string;
  from: Health;
  to: Health;
  reason: string | null;
}

export interface DeliveryResult {
  delivered: boolean;
  /** Provider-side id, when the transport returns one. */
  externalId: string | null;
  error: string | null;
}

export interface NotificationsAdapter {
  readonly id: string;
  send(notification: Notification, signal?: AbortSignal): Promise<DeliveryResult>;
  sendHealthChange(
    notification: HealthChangeNotification,
    signal?: AbortSignal,
  ): Promise<DeliveryResult>;
}
