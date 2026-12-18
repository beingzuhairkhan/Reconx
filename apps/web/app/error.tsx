"use client";

import { Button } from "../components/ui";
export default function ErrorPage({ reset }: { reset: () => void }) {
  return <main className="center"><section className="panel error-box"><h1>Workspace unavailable</h1>
    <p>The service did not respond. Try loading the workspace again.</p><Button onClick={reset}>Try again</Button></section></main>;
}

