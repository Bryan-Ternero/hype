import { Suspense } from "react";
import { PodcastDetail } from "@/components/podcast-detail";

async function Detail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <PodcastDetail id={id} />;
}

export default function Page(props: PageProps<"/podcasts/[id]">) {
  return (
    <Suspense fallback={null}>
      <Detail params={props.params} />
    </Suspense>
  );
}
