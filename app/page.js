import { redirect } from "next/navigation";
import { verifySession } from "@/lib/auth";

export default async function Home() {
  const authed = await verifySession();
  if (authed) {
    redirect(process.env.PLURALLOG_DESKTOP_SECRET ? "/hosting" : "/overview");
  } else {
    redirect("/login");
  }
}
