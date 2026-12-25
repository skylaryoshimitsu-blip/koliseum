import { redirect } from "next/navigation";

/** Where it was before it moved into Settings. */
export default function Moved() {
  redirect("/settings/automations");
}
