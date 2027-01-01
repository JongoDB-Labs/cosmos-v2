import { BrandMark } from "@/components/brand/brand-mark";

export function ConsentFrame({ children }: { children: React.ReactNode }) {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center px-4 py-10">
      <div className="w-full max-w-lg rounded-[var(--radius-lg)] border border-[var(--border)] bg-[var(--surface)] p-6 shadow-[var(--shadow-soft)] sm:p-8">
        <div className="mb-5">
          <BrandMark size="lg" />
        </div>
        {children}
      </div>
    </main>
  );
}
