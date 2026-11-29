import { useEffect, type CSSProperties } from "react";
import { Outlet, useNavigate } from "@tanstack/react-router";
import { QueryClientProvider } from "@tanstack/react-query";
import { SidebarInset, SidebarProvider } from "@sda/ui/components/sidebar";
import { onSessionEnd } from "../../shared/api/adminSession";
import { queryClient } from "../queryClient";
import AppSidebar from "./Sidebar";
import TopBar from "./TopBar";

const SIDEBAR_WIDTH = { "--sidebar-width": "13.75rem" } as CSSProperties;

function Layout() {
  const navigate = useNavigate();
  useEffect(
    () =>
      onSessionEnd(() => {
        queryClient.clear();
        void navigate({ to: "/admin-login", replace: true, ignoreBlocker: true });
      }),
    [navigate]
  );

  return (
    <SidebarProvider style={SIDEBAR_WIDTH}>
      <AppSidebar />
      <SidebarInset className="min-w-0 bg-background">
        <TopBar />
        <Outlet />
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
