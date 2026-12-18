import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { viewer } from "../../../lib/backend";
import { Workspace } from "../../../components/workspace";
import { nav } from "../../../lib/nav";

export default async function Page({ params }: { params: Promise<{ screen?: string[] }> }) {
  const { screen = [] } = await params;
  const active = screen[0] ?? "overview";
  if (!nav.some(item => item.id === active) || screen.length > 2 || (screen.length === 2 && active !== "transactions")) notFound();
  const user = await viewer();
  if (!user) {
    const jar = await cookies();
    if (jar.has("rx_refresh")) redirect("/session");
    redirect("/login");
  }
  const detail = screen[1]?.replace(/%3A/gi, ":");
  return <Workspace key={screen.join("/")} user={user} active={active} detail={detail} />;
}

