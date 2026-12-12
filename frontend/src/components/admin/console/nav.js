import {
  LayoutDashboard, Map, ShieldAlert, Siren, BrainCircuit, Headset, Users, Building2,
  UserCog, CreditCard, KeyRound, ToggleRight, Database, FileBarChart, ScrollText, Activity,
} from "lucide-react";

// The command-centre menu (SRS section 30). Each screen says honestly what it is:
//   live    – working with real data now
//   partial – real data, but only part of what the SRS asks for
//   planned – not built yet; the screen explains what it will show and what it needs first
// `section` = which admin access is needed (users, payments, incidents, team = super admin).
// `screen` picks the component; `view`/`reason` are passed to incident lists.

const P = (id, label, needs, extra = {}) => ({ id, label, status: "planned", needs, ...extra });

export const NAV = [
  {
    id: "command", label: "Command Centre", icon: LayoutDashboard,
    items: [
      { id: "dashboard", label: "Executive Dashboard", status: "live", screen: "dashboard" },
      { id: "live-ops", label: "Live Operations", status: "live", screen: "liveops", section: "incidents" },
      { id: "critical", label: "Critical Alerts", status: "live", screen: "incidents", view: "critical", section: "incidents",
        hint: "Unacknowledged for over 2 minutes, escalated, or priority P0." },
      { id: "system-overview", label: "System Overview", status: "partial", screen: "system" },
    ],
  },
  {
    id: "geo", label: "Geographic Intelligence", icon: Map,
    items: [
      { id: "geo-state", label: "State", status: "partial", screen: "regions", section: "users",
        hint: "Registered users by state. Incident maps by state come with the GIS phase." },
      P("geo-district", "District", "Official district boundaries (government GIS data)"),
      { id: "geo-city", label: "City", status: "partial", screen: "regions", section: "users",
        hint: "Registered users by city." },
      P("geo-zone", "Zone", "Municipal zone boundaries"),
      P("geo-ward", "Ward", "Ward / prabhag boundaries for the pilot city"),
      P("geo-locality", "Locality", "Locality and neighbourhood boundaries"),
      P("geo-grid", "Grid", "Configurable hexagon grid (H3) over incident locations"),
      P("geo-coverage", "Coverage", "A verified directory of police, hospitals and ambulances"),
    ],
  },
  {
    id: "safety", label: "Safety Operations", icon: ShieldAlert,
    items: [
      P("justice", "Justice", "Logging of 1091/100 call attempts and report workflows from the app"),
      { id: "sos-alerts", label: "SOS / Alert", status: "live", screen: "incidents", view: "all", reason: "sos", section: "incidents" },
      P("guardian", "Guardian", "Guardian Mode events sent from the app to the server (Phase 3b)"),
      P("guardian-city", "Guardian City", "Approved city safety advisories and coverage data"),
      { id: "safety-mode", label: "Defence / Safety Mode", status: "partial", screen: "incidents", view: "all", reason: "missed_checkin", section: "incidents",
        hint: "Missed safety check-ins that turned into alerts. Safety Mode start/stop events come with Phase 3b." },
      P("travel", "Travel", "Travel Monitor journeys (start, check-ins, arrival) from the app"),
      { id: "timed-checks", label: "Timed Checks", status: "partial", screen: "incidents", view: "all", reason: "missed_checkin", section: "incidents",
        hint: "Shows missed check-ins only; completed check-ins aren't sent to the server yet." },
      { id: "beacon", label: "Beacon", status: "live", screen: "incidents", view: "live", section: "incidents",
        hint: "SOS incidents currently sharing live location." },
      P("nearby", "Nearby Help / Aid", "A verified directory (the app currently uses public OpenStreetMap data)"),
    ],
  },
  {
    id: "incidents", label: "Incident Management", icon: Siren,
    items: [
      { id: "inc-new", label: "New", status: "live", screen: "incidents", view: "new", section: "incidents" },
      { id: "inc-active", label: "Active", status: "live", screen: "incidents", view: "active", section: "incidents" },
      { id: "inc-unack", label: "Unacknowledged", status: "live", screen: "incidents", view: "unacknowledged", section: "incidents" },
      { id: "inc-assigned", label: "Assigned", status: "live", screen: "incidents", view: "assigned", section: "incidents" },
      { id: "inc-escalated", label: "Escalated", status: "live", screen: "incidents", view: "escalated", section: "incidents" },
      { id: "inc-resolved", label: "Resolved", status: "live", screen: "incidents", view: "resolved", section: "incidents" },
      { id: "inc-closed", label: "Closed", status: "live", screen: "incidents", view: "closed", section: "incidents" },
      P("inc-followups", "Follow-ups", "Follow-up tasks with due dates on each case"),
      { id: "inc-history", label: "Case History", status: "live", screen: "incidents", view: "history", section: "incidents" },
    ],
  },
  {
    id: "intel", label: "Intelligence & Analytics", icon: BrainCircuit,
    items: ["Predictive", "Preventive", "Hotspot / Trend", "Temporal", "Demand Forecast", "Anomaly", "Service Coverage"]
      .map((l, i) => P(`intel-${i}`, l, "Several months of real incident data, then validated models with human review")),
  },
  {
    id: "crm", label: "Operations CRM", icon: Headset,
    items: [
      P("crm-helpdesk", "Help Desk", "Operator queues and help-desk requests"),
      P("crm-calls", "Calls", "A telephony provider (e.g. Exotel) connected to the server"),
      P("crm-requests", "Requests", "Citizen requests beyond SOS"),
      P("crm-tasks", "Tasks", "Task and follow-up tracking"),
      P("crm-assign", "Assignments", "Operator shifts and workload (see Workforce)"),
      { id: "crm-comms", label: "Communication History", status: "partial", screen: "incidents", view: "history", section: "incidents",
        hint: "SOS alerts and whether trusted contacts were messaged. Calls and push messages come later." },
      P("crm-qa", "QA", "Case review and SOP checklists"),
    ],
  },
  {
    id: "workforce", label: "Workforce", icon: Users,
    items: [
      { id: "wf-operators", label: "Operators", status: "partial", screen: "team", section: "team",
        hint: "Admins with Incidents access act as operators for now." },
      { id: "wf-supervisors", label: "Supervisors", status: "partial", screen: "team", section: "team" },
      { id: "wf-teams", label: "Teams", status: "partial", screen: "team", section: "team" },
      P("wf-shifts", "Shifts", "Shift rosters and handover rules"),
      P("wf-availability", "Availability", "Operator status (available, busy, off shift)"),
      P("wf-attendance", "Attendance", "Login/logout tracking for operators"),
      { id: "wf-handover", label: "Handover", status: "live", screen: "handover", section: "incidents",
        hint: "End of shift: note what the next operator must know. Saved with the open cases at that moment." },
      P("wf-performance", "Performance", "Acknowledgement and resolution times per operator"),
    ],
  },
  {
    id: "agency", label: "Agency Network", icon: Building2,
    items: ["Police", "Helplines", "Ambulance", "Hospitals", "Other Services", "Integration Status"]
      .map((l, i) => P(`agency-${i}`, l, "A verified agency directory and, for integrations, written permission from each agency")),
  },
  {
    id: "users", label: "User Management", icon: UserCog,
    items: [
      { id: "um-accounts", label: "Accounts", status: "partial", screen: "users", section: "users",
        hint: "Counts per phone. Individual accounts arrive with sign-in (Phase 4)." },
      ...["Profiles", "Verification", "Devices", "Sessions", "Consent", "Status", "Deletion Requests"]
        .map((l, i) => P(`um-${i}`, l, "User accounts with sign-in (Phase 4)")),
    ],
  },
  {
    id: "payments", label: "Subscription & Payments", icon: CreditCard,
    items: [
      P("pay-plans", "Plans", "Google Play Billing and Razorpay set up (Phase 4)"),
      { id: "pay-subs", label: "Subscriptions", status: "live", screen: "payments", section: "payments" },
      { id: "pay-tx", label: "Transactions", status: "partial", screen: "payments", section: "payments" },
      ...["Renewals", "Refunds", "Invoices", "Coupons", "Reconciliation"].map((l, i) => P(`pay-${i}`, l, "Payments going live (Phase 4)")),
      { id: "pay-mis", label: "Revenue MIS", status: "partial", screen: "payments", section: "payments" },
    ],
  },
  {
    id: "roles", label: "Roles & Permissions", icon: KeyRound,
    items: [
      { id: "roles-roles", label: "Roles", status: "partial", screen: "team", section: "team",
        hint: "Super admin and admin, with Incidents / Users / Payments access per person." },
      { id: "roles-perms", label: "Permissions", status: "partial", screen: "team", section: "team" },
      ...["Module", "Screen", "Field", "Geographic Scope", "Approvals", "Access Reviews"]
        .map((l, i) => P(`roles-${i}`, l, "Finer-grained roles (state/district/city admins, operators, auditors)")),
    ],
  },
  {
    id: "features", label: "Feature Management", icon: ToggleRight,
    items: ["Registry", "Configuration", "Plan Mapping", "Role Mapping", "Geography", "Rollout", "Usage"]
      .map((l, i) => P(`feat-${i}`, l, "A feature switchboard on the server that the app reads at start-up")),
  },
  {
    id: "master", label: "Master Data", icon: Database,
    items: ["Geography", "Organisations", "Agencies", "Emergency Services", "Incident Types", "Priorities", "Status", "SLA", "Notifications", "Languages", "Payment Masters"]
      .map((l, i) => P(`md-${i}`, l, "Admin-editable master lists with approval and history")),
  },
  {
    id: "mis", label: "MIS & Reports", icon: FileBarChart,
    items: ["Operational", "Geographic", "SLA", "Workforce", "Agency", "Predictive / Preventive", "Commercial", "System"]
      .map((l, i) => P(`mis-${i}`, l, "Report builder with Excel/PDF export and scheduling")),
  },
  {
    id: "audit", label: "Security & Audit", icon: ScrollText,
    items: [
      { id: "audit-activity", label: "Activity Logs", status: "live", screen: "audit", section: "team" },
      { id: "audit-access", label: "Data Access", status: "live", screen: "audit", view: "data_access", section: "team",
        hint: "Every time an admin opened an incident (personal data and location)." },
      ...["Security Events", "Approvals", "Compliance", "Export Logs"].map((l, i) => P(`aud-${i}`, l, "Security monitoring and approval workflows")),
    ],
  },
  {
    id: "system", label: "System Health", icon: Activity,
    items: [
      { id: "sys-apis", label: "APIs", status: "live", screen: "system" },
      { id: "sys-db", label: "Database", status: "live", screen: "system" },
      P("sys-events", "Event Pipeline", "An event pipeline (only needed at larger scale)"),
      { id: "sys-notif", label: "Notifications", status: "partial", screen: "system", hint: "Shows whether SMS / WhatsApp sending is switched on." },
      P("sys-tel", "Telephony", "A telephony provider"),
      { id: "sys-integrations", label: "Integrations", status: "partial", screen: "system" },
      P("sys-uptime", "Uptime", "An external uptime monitor (e.g. UptimeRobot, free)"),
      P("sys-backup", "Backup", "MongoDB Atlas backups (paid Flex plan includes daily snapshots)"),
      P("sys-dr", "DR", "A written disaster-recovery plan and a tested restore"),
    ],
  },
];

// Planned screens inherit their menu's access, so e.g. an operator never sees User Management at all
const GROUP_SECTION = {
  safety: "incidents", incidents: "incidents", crm: "incidents", intel: "incidents", agency: "incidents",
  users: "users", payments: "payments",
  workforce: "team", roles: "team", features: "team", master: "team", mis: "team", audit: "team",
};
NAV.forEach((g) => g.items.forEach((i) => { if (!i.section && GROUP_SECTION[g.id]) i.section = GROUP_SECTION[g.id]; }));

export const ALL_ITEMS = NAV.flatMap((g) => g.items.map((i) => ({ ...i, group: g.label, groupId: g.id })));
export const findItem = (id) => ALL_ITEMS.find((i) => i.id === id);

export const canSee = (item, sections) => !item.section || sections.includes(item.section);

// Where each role lands after signing in
export const landingFor = (me) => {
  if (me.role === "super_admin") return "dashboard";
  if (me.sections.includes("incidents")) return "live-ops";
  if (me.sections.includes("users")) return "um-accounts";
  if (me.sections.includes("payments")) return "pay-subs";
  return "dashboard";
};
