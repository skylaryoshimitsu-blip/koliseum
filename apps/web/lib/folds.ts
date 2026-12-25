/** The side columns that can be folded away, as the cookie holds them: "menu.chats". */
export interface Folds { menu: boolean; chats: boolean }

export const FOLDS_COOKIE = "folds";

export function readFolds(value: string | undefined): Folds {
  const away = (value ?? "").split(".");
  return { menu: away.includes("menu"), chats: away.includes("chats") };
}
