import { redirect } from "next/navigation";
import { viewer } from "../../lib/backend";
import { Login } from "../../components/login";
export default async function Page() {
  if (await viewer()) redirect("/");
  return <Login />;
}

