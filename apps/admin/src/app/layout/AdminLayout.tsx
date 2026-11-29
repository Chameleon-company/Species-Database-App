import { Suspense, useEffect, type CSSProperties } from "react";
import { Outlet, useLocation, useNavigate } from "react-router-dom";
import { QueryClientProvider, useQueryClient } from "@tanstack/react-query";
import { SidebarInset, SidebarProvider } from "@sda/ui/components/sidebar";
import { onSessionEnd } from "../../shared/api/adminSession";
import PageSkeleton from "../../shared/ui/PageSkeleton";
import PageBoundary from "../PageBoundary";
import { queryClient } from "../queryClient";
import AppSidebar from "./Sidebar";
import TopBar from "./TopBar";

const SIDEBAR_WIDTH = { "--sidebar-width": "13.75rem" } as CSSProperties;

function Page() {
  const { pathname } = useLocation();

  return (
    <PageBoundary>
      <Suspense key={pathname} fallback={<PageSkeleton />}>
        <Outlet />
      </Suspense>
    </PageBoundary>
  );
}

function Layout() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  useEffect(
    () =>
      onSessionEnd(() => {
        queryClient.clear();
        void navigate("/admin-login", { replace: true });
      }),
    [navigate, queryClient]
  );

  return (
    <SidebarProvider style={SIDEBAR_WIDTH}>
      <AppSidebar />
      <SidebarInset className="min-w-0 bg-background">
        <TopBar />
        <Page />
      </SidebarInset>
    </SidebarProvider>
  );
}

export default function AdminLayout() {
  return (
    <QueryClientProvider client={queryClient}>
      <Layout />
    </QueryClientProvider>
  );
}
