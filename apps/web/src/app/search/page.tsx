import { Suspense } from "react";
import { Search } from "@/components/search";

export const metadata = { title: "Search — Hype" };

export default function Page() {
  return (
    <Suspense fallback={null}>
      <Search />
    </Suspense>
  );
}
