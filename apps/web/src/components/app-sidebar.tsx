import {
	IconBriefcase,
	IconBuilding,
	IconBuildingStore,
	IconBuildings,
	IconCalendarDollar,
	IconChartBar,
	IconChecklist,
	IconClipboardCheck,
	IconCode,
	IconCpu,
	IconDashboard,
	IconFileDescription,
	IconKey,
	IconLink,
	IconListDetails,
	IconMapPin,
	IconMapPinCheck,
	IconMapPins,
	IconMessageQuestion,
	IconMessages,
	IconMoodSmile,
	IconPlugConnected,
	IconShare,
	IconSitemap,
	IconSpeakerphone,
	IconTarget,
	IconUsers,
	IconWorldCheck,
} from "@tabler/icons-react";
import { Link } from "@tanstack/react-router";
import type { FeaturesConfig } from "@workspace/config/types";
import { brandLinkParams, orgLinkParams } from "@workspace/lib/app-urls";
import type { BrandWithPrompts } from "@workspace/lib/db/schema";

import {
	Sidebar,
	SidebarContent,
	SidebarFooter,
	SidebarHeader,
	SidebarMenu,
	SidebarMenuButton,
	SidebarMenuItem,
	useSidebar,
} from "@workspace/ui/components/sidebar";
import { Logo } from "@/components/logo";
import { NavAppInfo } from "@/components/nav-app-info";
import { type NavGroup, type NavItem, NavMain } from "@/components/nav-main";
import { NavUser } from "@/components/nav-user";
import { useDeploymentFeatures } from "@/hooks/use-deployment-features";
import { useViewer } from "@/hooks/use-route-context";
import { adminNavItems } from "@/lib/admin-nav";
import type { OrganizationSummary } from "@/lib/organizations/types";
import type { ShellScope } from "@/lib/shell-scope";

export type AppSidebarProps = ShellScope;

function organizationGroups(organization: OrganizationSummary, features?: FeaturesConfig): NavGroup[] {
	const params = orgLinkParams(organization);
	const items: NavItem[] = [
		{ title: "Organization", link: { to: "/app/org/$org/settings", params }, icon: IconBriefcase, exact: true },
		{ title: "Brands", link: { to: "/app/org/$org/settings/brands", params }, icon: IconBuildings },
	];

	if (features?.teamInvites) {
		items.push({ title: "Team", link: { to: "/app/org/$org/settings/members", params }, icon: IconUsers });
	}

	items.push({ title: "API Keys", link: { to: "/app/org/$org/settings/api-keys", params }, icon: IconKey });

	const docs: NavItem[] = [
		{ title: "API", link: { to: "/app/org/$org/settings/api", params }, icon: IconCode },
		{ title: "MCP", link: { to: "/app/org/$org/settings/mcp", params }, icon: IconPlugConnected },
	];

	return [
		{ label: "Organization Settings", items },
		{ label: "Docs", items: docs },
	];
}

function brandGroups(organization: OrganizationSummary, brand: BrandWithPrompts): NavGroup[] {
	const params = brandLinkParams(organization, brand);
	const dashboard: NavItem[] = [
		{ title: "Overview", link: { to: "/app/org/$org/brand/$brand", params }, icon: IconDashboard, exact: true },
	];

	if (brand.onboarded) {
		dashboard.push(
			{ title: "Visibility", link: { to: "/app/org/$org/brand/$brand/visibility", params }, icon: IconChartBar },
			{
				title: "Local Visibility",
				link: { to: "/app/org/$org/brand/$brand/local-visibility", params },
				icon: IconMapPins,
			},
			{
				title: "Fact Accuracy",
				link: { to: "/app/org/$org/brand/$brand/fact-accuracy", params },
				icon: IconClipboardCheck,
			},
			{
				title: "Share of Voice",
				link: { to: "/app/org/$org/brand/$brand/share-of-voice", params },
				icon: IconSpeakerphone,
			},
			{ title: "Sentiment", link: { to: "/app/org/$org/brand/$brand/sentiment", params }, icon: IconMoodSmile },
			{ title: "Responses", link: { to: "/app/org/$org/brand/$brand/responses", params }, icon: IconMessages },
			{ title: "Query Fan-Out", link: { to: "/app/org/$org/brand/$brand/query-fan-out", params }, icon: IconSitemap },
			{ title: "Citations", link: { to: "/app/org/$org/brand/$brand/citations", params }, icon: IconLink },
			{ title: "Opportunities", link: { to: "/app/org/$org/brand/$brand/opportunities", params }, icon: IconTarget },
			{ title: "Site Audit", link: { to: "/app/org/$org/brand/$brand/site-audit", params }, icon: IconWorldCheck },
			{ title: "Actions", link: { to: "/app/org/$org/brand/$brand/actions", params }, icon: IconChecklist },
			{
				title: "Shared Reports",
				link: { to: "/app/org/$org/brand/$brand/shared-reports", params },
				icon: IconShare,
			},
		);
	}

	const brandSettings: NavItem = {
		title: "Brand",
		link: { to: "/app/org/$org/brand/$brand/settings/brand", params },
		icon: IconBuilding,
	};
	const groups: NavGroup[] = [{ label: "Dashboard", items: dashboard }];

	if (!brand.onboarded) {
		groups.push({ label: "Settings", items: [brandSettings] });
	} else {
		groups.push({
			label: "Settings",
			items: [
				brandSettings,
				{
					title: "Competitors",
					link: { to: "/app/org/$org/brand/$brand/settings/competitors", params },
					icon: IconBuildings,
				},
				{
					title: "Prompts",
					link: { to: "/app/org/$org/brand/$brand/settings/prompts", params },
					icon: IconListDetails,
				},
				{
					title: "Service Areas",
					link: { to: "/app/org/$org/brand/$brand/settings/service-areas", params },
					icon: IconMapPin,
				},
				{
					title: "Place IDs",
					link: { to: "/app/org/$org/brand/$brand/settings/place-ids", params },
					icon: IconMapPinCheck,
				},
				{
					title: "Business Facts",
					link: { to: "/app/org/$org/brand/$brand/settings/business-facts", params },
					icon: IconFileDescription,
				},
				{
					title: "Local Competitors",
					link: { to: "/app/org/$org/brand/$brand/settings/local-competitors", params },
					icon: IconBuildingStore,
				},
				{
					title: "Local Prompts",
					link: { to: "/app/org/$org/brand/$brand/settings/local-prompts", params },
					icon: IconMessageQuestion,
				},
				{
					title: "Run Plan",
					link: { to: "/app/org/$org/brand/$brand/settings/run-plan", params },
					icon: IconCalendarDollar,
				},
				{
					title: "Site Audit",
					link: { to: "/app/org/$org/brand/$brand/settings/site-audit", params },
					icon: IconSitemap,
				},
				{ title: "LLMs", link: { to: "/app/org/$org/brand/$brand/settings/llms", params }, icon: IconCpu },
			],
		});
	}

	return groups;
}

export function AppSidebar({ section, organization, brand }: AppSidebarProps) {
	const { setOpenMobile } = useSidebar();
	const { isAdmin, hasReportAccess } = useViewer();
	const features = useDeploymentFeatures();
	// Reports are disabled entirely in cloud; hide the nav entry there.
	const reportsEnabled = features?.reportGeneration ?? true;

	// A gate page offers no destinations: every link would either 404 or bounce
	// the user straight back to the gate.
	const adminItems = section === "account" ? [] : adminNavItems({ isAdmin, hasReportAccess, reportsEnabled });

	const groups: NavGroup[] = [
		...(section === "brand" && organization && brand ? brandGroups(organization, brand) : []),
		...(section === "organization" && organization ? organizationGroups(organization, features) : []),
		...(section === "admin" && adminItems.length > 0 ? [{ label: "Admin", items: adminItems }] : []),
	];
	const brandmark = (
		<>
			<Logo iconClassName="!size-5" />
		</>
	);

	return (
		<Sidebar variant="inset">
			<SidebarHeader>
				<SidebarMenu>
					<SidebarMenuItem>
						{/* On a gate page the mark still says whose product this is, but it
						    leads nowhere — /app would redirect right back here. */}
						{section === "account" ? (
							<div className="flex items-center gap-2 p-2">{brandmark}</div>
						) : (
							<SidebarMenuButton size="lg" render={<Link to="/app" onClick={() => setOpenMobile(false)} />}>
								{brandmark}
							</SidebarMenuButton>
						)}
					</SidebarMenuItem>
				</SidebarMenu>
			</SidebarHeader>
			<SidebarContent>
				<NavMain groups={groups} />
			</SidebarContent>
			<SidebarFooter>
				<NavUser showOrganizations={section !== "account"} adminItems={section === "admin" ? [] : adminItems} />
				<NavAppInfo />
			</SidebarFooter>
		</Sidebar>
	);
}
