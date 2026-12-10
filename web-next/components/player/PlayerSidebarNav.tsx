'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { House } from 'lucide-react'

export default function PlayerSidebarNav() {
  const pathname = usePathname()
  const isActive = pathname === '/player'

  return (
    <nav className="flex flex-col">
      <Link
        href="/player"
        aria-current={isActive ? 'page' : undefined}
        className={
          isActive
            ? 'flex h-7 items-center gap-2 rounded-[4px] bg-accent px-2 text-body leading-5 font-medium text-foreground outline-none transition-[background-color,color,transform] duration-150 focus-visible:ring-2 focus-visible:ring-ring/40 active:scale-[0.98]'
            : 'flex h-7 items-center gap-2 rounded-[4px] px-2 text-body leading-5 text-muted-foreground hover:bg-accent hover:text-foreground outline-none transition-[background-color,color,transform] duration-150 focus-visible:ring-2 focus-visible:ring-ring/40 active:scale-[0.98]'
        }
      >
        <House className={isActive ? 'size-4 shrink-0 text-foreground' : 'size-4 shrink-0'} />
        <span className="min-w-0 flex-1 truncate">My Hub</span>
      </Link>
    </nav>
  )
}
