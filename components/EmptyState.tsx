import { cn } from "@/lib/utils/cn";

/** The one look for "nothing matched" boxes, so every page shows the same thing. */
export function EmptyState({
  title,
  description,
  headingLevel: Heading = "h3",
  className
}: {
  title: string;
  description: string;
  headingLevel?: "h2" | "h3";
  className?: string;
}) {
  return (
    <div className={cn("quiet-card p-8 text-center", className)}>
      <Heading className="text-lg font-semibold text-ink">{title}</Heading>
      <p className="mt-2 text-sm leading-6 text-black/70">{description}</p>
    </div>
  );
}
