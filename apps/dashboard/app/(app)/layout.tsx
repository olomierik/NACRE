import { AppShell } from '@/components/app-shell';

/** Every page with the sidebar. Outside it: /signin and the /go redirects. */
export default function AppLayout({ children }: { children: React.ReactNode }) {
  return <AppShell>{children}</AppShell>;
}
