import Link from 'next/link'
import { posts } from '@/lib/blog'

export const metadata = { title: 'Blog | CoachXYZ' }

export default function BlogPage() {
  return (
    <main
      id="main"
      tabIndex={-1}
      className="landing-site bg-background text-foreground-strong antialiased"
    >
      <section className="landing-frame landing-section">
        <h1 className="landing-heading">Product updates and coaching research.</h1>
        <p className="mt-4 max-w-xl text-lead leading-7 text-muted-foreground">
          Product updates, research notes and coaching playbooks.
        </p>
      </section>
      <section className="landing-frame landing-section">
        <div className="divide-y divide-border border-y border-border">
          {posts.map((p) => (
            <Link
              key={p.slug}
              href={`/blog/${p.slug}`}
              className="group grid gap-3 py-6 sm:grid-cols-[200px_1fr] sm:gap-8 transition-colors duration-[var(--dur-base)] hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
            >
              <p className="font-mono text-caption text-muted-foreground tabular-nums">
                {p.tag} • {p.date}
              </p>
              <div>
                <h2 className="text-lead font-medium leading-snug group-hover:text-link group-hover:underline">
                  {p.title}
                </h2>
                <p className="mt-1.5 max-w-xl text-body leading-6 text-muted-foreground">
                  {p.excerpt}
                </p>
              </div>
            </Link>
          ))}
        </div>
      </section>
    </main>
  )
}
