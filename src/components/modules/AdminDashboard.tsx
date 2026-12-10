import React, { useState, useEffect, useRef, useMemo } from "react";
import { useUnifiedData } from "../../contexts/UnifiedDataContext";
import { useAuth } from "../../contexts/AuthContext";
import { COLLECTIONS } from "../../types";
import { formatDate } from "../../lib/utils";
import { db } from "../../lib/firebase";
import { collection, getDocs, doc, updateDoc, query, where } from "firebase/firestore";
import Card from "../common/Card";
import Button from "../common/Button";

// ============================================================
// Types
// ============================================================
type ReminderType = "warranty" | "insurance" | "puc";
type TypeFilter = "all" | ReminderType;

interface CombinedReminder {
  key: string;
  id: string;
  type: ReminderType;
  customer_name: string;
  vehicle_number: string;
  product_name: string;
  expiry_date: string;
  days_until_expiry: number;
  mobile_number: string;
  reminder_to_send: boolean;
  last_reminder_at?: string;
}

const TYPE_META: Record<ReminderType, { label: string; chip: string }> = {
  warranty:  { label: "Warranty",  chip: "bg-indigo-100 text-indigo-700" },
  insurance: { label: "Insurance", chip: "bg-purple-100 text-purple-700" },
  puc:       { label: "PUC",       chip: "bg-emerald-100 text-emerald-700" },
};

// Re-send window for insurance / PUC reminders (days)
const RESEND_AFTER_DAYS = 7;

// ============================================================
// Helpers
// ============================================================
const calcDaysLeft = (expiryDate: string): number => {
  if (!expiryDate) return 9999;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const exp = new Date(expiryDate + "T00:00:00");
  return Math.round((exp.getTime() - today.getTime()) / 86400000);
};

const daysBadgeClass = (days: number) =>
  days <= 1
    ? "bg-red-100 text-red-800"
    : days <= 7
    ? "bg-orange-100 text-orange-800"
    : "bg-yellow-100 text-yellow-800";

const daysLabel = (days: number, short = false) =>
  days < 0 ? (short ? "Exp." : "Expired") : short ? `${days}d` : `${days} days`;

const WhatsAppIcon = ({ className = "w-4 h-4" }: { className?: string }) => (
  <svg className={className} fill="currentColor" viewBox="0 0 24 24">
    <path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z" />
  </svg>
);

// ============================================================
// Component
// ============================================================
const AdminDashboard: React.FC = () => {
  const { user } = useAuth();
  const { reminders, stats, meta, updateItem, loading, refreshData } = useUnifiedData();

  const [filterDays, setFilterDays] = useState<number>(30);
  const [typeFilter, setTypeFilter] = useState<TypeFilter>("all");

  // ── Insurance & PUC records (loaded straight from Firestore) ────
  const [insuranceRecords, setInsuranceRecords] = useState<any[]>([]);
  const [pucRecords, setPucRecords] = useState<any[]>([]);

  // ── Pagination State ────────────────────────────────────────────
  const [currentPage, setCurrentPage] = useState<number>(1);
  const itemsPerPage = 10;

  // ── Track if we opened WhatsApp (to refresh when we come back) ──
  const pendingWhatsAppRefresh = useRef<boolean>(false);

  // ── Load only the logged-in user's insurance + PUC records ──────
  const loadExtraRecords = async () => {
    if (!user) return;

    try {
      const [insSnap, pucSnap] = await Promise.all([
        getDocs(query(collection(db, "insurance"), where("createdBy", "==", user.uid))),
        getDocs(query(collection(db, "puc"), where("createdBy", "==", user.uid))),
      ]);
      setInsuranceRecords(insSnap.docs.map((d) => ({ id: d.id, ...d.data() })));
      setPucRecords(pucSnap.docs.map((d) => ({ id: d.id, ...d.data() })));
    } catch (err) {
      // e.g. rules not added yet — don't break the warranty dashboard
      console.error("Error loading insurance/PUC reminders:", err);
    }
  };

  const refreshAll = async () => {
    await Promise.all([refreshData(), loadExtraRecords()]);
  };

  // ── Auto-refresh on mount / when page becomes visible again ───
  useEffect(() => {
    refreshAll();

    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        refreshAll();
        if (pendingWhatsAppRefresh.current) {
          pendingWhatsAppRefresh.current = false;
          setTimeout(() => refreshAll(), 500);
        }
      }
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.uid]);

  // ── Build the combined reminder list ────────────────────────────
  const allReminders: CombinedReminder[] = useMemo(() => {
    const warranty: CombinedReminder[] = (reminders || []).map((r: any) => ({
      key: `warranty-${r.id}`,
      id: r.id,
      type: "warranty",
      customer_name: r.customer_name,
      vehicle_number: r.vehicle_number,
      product_name: r.product_name,
      expiry_date: r.expiry_date,
      days_until_expiry: r.days_until_expiry,
      mobile_number: r.mobile_number,
      reminder_to_send: !!r.reminder_to_send,
    }));

    const toDue = (days: number, lastAt?: string) => {
      if (days > filterDays) return false;
      if (!lastAt) return days <= 30;
      const since = (Date.now() - new Date(lastAt).getTime()) / 86400000;
      return since >= RESEND_AFTER_DAYS;
    };

    const insurance: CombinedReminder[] = insuranceRecords.map((r) => {
      const days = calcDaysLeft(r.expiryDate);
      return {
        key: `insurance-${r.id}`,
        id: r.id,
        type: "insurance",
        customer_name: r.customerName,
        vehicle_number: r.vehicleNumber,
        product_name: r.insuranceCompany ? `Insurance (${r.insuranceCompany})` : "Car Insurance",
        expiry_date: r.expiryDate,
        days_until_expiry: days,
        mobile_number: r.phone,
        reminder_to_send: toDue(days, r.lastReminderAt),
        last_reminder_at: r.lastReminderAt,
      };
    });

    const puc: CombinedReminder[] = pucRecords.map((r) => {
      const days = calcDaysLeft(r.expiryDate);
      return {
        key: `puc-${r.id}`,
        id: r.id,
        type: "puc",
        customer_name: r.customerName,
        vehicle_number: r.vehicleNumber,
        product_name: "PUC Certificate",
        expiry_date: r.expiryDate,
        days_until_expiry: days,
        mobile_number: r.phone,
        reminder_to_send: toDue(days, r.lastReminderAt),
        last_reminder_at: r.lastReminderAt,
      };
    });

    return [...warranty, ...insurance, ...puc].sort(
      (a, b) => a.days_until_expiry - b.days_until_expiry
    );
  }, [reminders, insuranceRecords, pucRecords, filterDays]);

  // ── Extra stats (next 30 days, includes already expired) ────────
  const insuranceExpiring = insuranceRecords.filter(
    (r) => calcDaysLeft(r.expiryDate) <= 30
  ).length;
  const pucExpiring = pucRecords.filter(
    (r) => calcDaysLeft(r.expiryDate) <= 30
  ).length;

  // ── WhatsApp Message Send (Gujarati) ───────────────────────────
  const buildMessage = (item: CombinedReminder): string => {
    const date = formatDate(item.expiry_date);
    const expired = item.days_until_expiry < 0;

    if (item.type === "insurance") {
      return `પ્રિય ${item.customer_name},

તમારી કાર (નંબર: ${item.vehicle_number}) નો ${item.product_name} ${date} ના રોજ ${expired ? "સમાપ્ત થઈ ગયો છે" : "સમાપ્ત થાય છે"}.

કૃપા કરીને સમયસર ઇન્સ્યોરન્સ રીન્યુ કરાવો, જેથી તમારું વાહન સુરક્ષિત રહે.

આભાર,
Sai Motors`;
    }

    if (item.type === "puc") {
      return `પ્રિય ${item.customer_name},

તમારી કાર (નંબર: ${item.vehicle_number}) નું PUC સર્ટિફિકેટ ${date} ના રોજ ${expired ? "સમાપ્ત થઈ ગયું છે" : "સમાપ્ત થાય છે"}.

દંડથી બચવા માટે કૃપા કરીને સમયસર PUC રીન્યુ કરાવો.

આભાર,
Sai Motors`;
    }

    return `પ્રિય ${item.customer_name},

તમારી ${item.product_name} (વાહન નંબર: ${item.vehicle_number}) ની વોરંટી ${date} ના રોજ સમાપ્ત થાય છે.

કૃપા કરીને નવીકરણ (renewal) અથવા સર્વિસ માટે અમારી મુલાકાત લો.

આભાર,
Sai Motors`;
  };

  const openWhatsApp = (item: CombinedReminder): boolean => {
    let cleanNumber = (item.mobile_number || "").replace(/[^\d]/g, "");
    if (cleanNumber.length === 10) {
      cleanNumber = "91" + cleanNumber; // India code — adjust if needed
    }

    if (!cleanNumber) {
      alert("❌ Customer mobile number not found");
      return false;
    }

    const url = `https://wa.me/${cleanNumber}?text=${encodeURIComponent(buildMessage(item))}`;
    window.open(url, "_blank");
    return true;
  };

  // ── Send Reminder with Database Update ──────────────────────
  const handleSendReminder = async (item: CombinedReminder) => {
    if (!window.confirm(`Send ${TYPE_META[item.type].label} reminder to ${item.customer_name}?`)) {
      return;
    }

    try {
      let success = false;

      if (item.type === "warranty") {
        const result = await updateItem(COLLECTIONS.MAPPINGS, item.id, {
          "reminder_status.renewal_sent": true,
          "reminder_status.whatsapp_sent": true,
          "reminder_status.sent_at": new Date().toISOString(),
          updated_at: new Date().toISOString(),
        });
        success = result.success;
      } else {
        const collectionName = item.type === "insurance" ? "insurance" : "puc";
        await updateDoc(doc(db, collectionName, item.id), {
          lastReminderAt: new Date().toISOString(),
          reminderSent: true,
          updatedAt: new Date().toISOString(),
        });
        success = true;
      }

      if (success) {
        pendingWhatsAppRefresh.current = true;
        const opened = openWhatsApp(item);
        await refreshAll();
        if (opened) {
          alert(`✅ WhatsApp reminder sent successfully to ${item.customer_name}`);
        }
      } else {
        alert("❌ Error updating reminder status");
      }
    } catch (error) {
      console.error("Error sending reminder:", error);
      alert("❌ Error sending reminder");
    }
  };

  // ── Reset to page 1 when filters change ──────────────────────
  const handleFilterChange = (days: number) => {
    setFilterDays(days);
    setCurrentPage(1);
  };

  const handleTypeChange = (type: TypeFilter) => {
    setTypeFilter(type);
    setCurrentPage(1);
  };

  // ✅ Loading Skeleton
  if (loading) {
    return (
      <div className="space-y-6 px-4 md:px-0">
        <h1 className="text-xl md:text-3xl font-bold text-gray-800">
          Admin Dashboard
        </h1>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((i) => (
            <div
              key={i}
              className="bg-white p-6 rounded-xl shadow-lg animate-pulse"
            >
              <div className="h-8 bg-gray-200 rounded w-16 mx-auto mb-2"></div>
              <div className="h-4 bg-gray-200 rounded w-24 mx-auto"></div>
            </div>
          ))}
        </div>

        <div className="bg-white p-6 rounded-xl shadow-lg">
          <div className="h-6 bg-gray-200 rounded w-48 mb-4"></div>
          <div className="space-y-3">
            {[1, 2, 3, 4, 5].map((i) => (
              <div
                key={i}
                className="h-12 bg-gray-100 rounded animate-pulse"
              ></div>
            ))}
          </div>
        </div>
      </div>
    );
  }

  // ── Filter Reminders (days window) ─────────────────────────────
  const inWindow = allReminders.filter((r) => r.days_until_expiry <= filterDays);

  const typeCounts = {
    all: inWindow.length,
    warranty: inWindow.filter((r) => r.type === "warranty").length,
    insurance: inWindow.filter((r) => r.type === "insurance").length,
    puc: inWindow.filter((r) => r.type === "puc").length,
  };

  const filteredReminders =
    typeFilter === "all" ? inWindow : inWindow.filter((r) => r.type === typeFilter);

  // ── Pagination Logic ───────────────────────────────────────────
  const totalItems = filteredReminders.length;
  const totalPages = Math.ceil(totalItems / itemsPerPage);
  const indexOfLastItem = currentPage * itemsPerPage;
  const indexOfFirstItem = indexOfLastItem - itemsPerPage;
  const currentReminders = filteredReminders.slice(indexOfFirstItem, indexOfLastItem);

  // ── Page Navigation ────────────────────────────────────────────
  const goToPage = (page: number) => {
    if (page >= 1 && page <= totalPages) {
      setCurrentPage(page);
    }
  };

  const goToPreviousPage = () => {
    if (currentPage > 1) {
      setCurrentPage(currentPage - 1);
    }
  };

  const goToNextPage = () => {
    if (currentPage < totalPages) {
      setCurrentPage(currentPage + 1);
    }
  };

  // ── Generate Page Numbers ─────────────────────────────────────
  const getPageNumbers = () => {
    const pageNumbers: (number | string)[] = [];
    const maxVisiblePages = 5;

    if (totalPages <= maxVisiblePages) {
      for (let i = 1; i <= totalPages; i++) {
        pageNumbers.push(i);
      }
    } else {
      const halfVisible = Math.floor(maxVisiblePages / 2);
      let startPage = Math.max(currentPage - halfVisible, 1);
      let endPage = Math.min(startPage + maxVisiblePages - 1, totalPages);

      if (endPage - startPage < maxVisiblePages - 1) {
        startPage = Math.max(endPage - maxVisiblePages + 1, 1);
      }

      if (startPage > 1) {
        pageNumbers.push(1);
        if (startPage > 2) pageNumbers.push("...");
      }

      for (let i = startPage; i <= endPage; i++) {
        pageNumbers.push(i);
      }

      if (endPage < totalPages) {
        if (endPage < totalPages - 1) pageNumbers.push("...");
        pageNumbers.push(totalPages);
      }
    }

    return pageNumbers;
  };

  const typeTabs: { id: TypeFilter; label: string }[] = [
    { id: "all", label: "All" },
    { id: "warranty", label: "Warranty" },
    { id: "insurance", label: "Insurance" },
    { id: "puc", label: "PUC" },
  ];

  const statusBadge = (item: CombinedReminder) => {
    if (item.reminder_to_send) {
      return (
        <span className="px-2 py-1 bg-blue-100 text-blue-800 text-xs rounded-full">
          Reminder due
        </span>
      );
    }
    if (item.last_reminder_at) {
      return (
        <span className="px-2 py-1 bg-green-100 text-green-800 text-xs rounded-full">
          Sent
        </span>
      );
    }
    return (
      <span className="px-2 py-1 bg-gray-100 text-gray-800 text-xs rounded-full">
        Monitoring
      </span>
    );
  };

  return (
    <div className="space-y-6 px-4 md:px-0">
      <h1 className="text-xl md:text-3xl font-bold text-gray-800">
        Admin Dashboard
      </h1>

      {!meta.isOnline && (
        <div className="p-4 bg-yellow-100 text-yellow-800 rounded-lg border border-yellow-300">
          <div className="flex items-center">
            <svg
              className="w-5 h-5 mr-2 flex-shrink-0"
              fill="currentColor"
              viewBox="0 0 20 20"
            >
              <path
                fillRule="evenodd"
                d="M8.257 3.099c.765-1.36 2.722-1.36 3.486 0l5.58 9.92c.75 1.334-.213 2.98-1.742 2.98H4.42c-1.53 0-2.493-1.646-1.743-2.98l5.58-9.92zM11 13a1 1 0 11-2 0 1 1 0 012 0zm-1-8a1 1 0 00-1 1v3a1 1 0 002 0V6a1 1 0 00-1-1z"
                clipRule="evenodd"
              />
            </svg>
            <span className="text-sm">You are offline. Showing cached data.</span>
          </div>
        </div>
      )}

      {/* Stats Cards - 2 cols on mobile, 4 on desktop */}
      <div className="grid grid-cols-2 md:grid-cols-2 lg:grid-cols-4 gap-3 md:gap-4">
        <Card className="text-center !p-4 md:!p-6">
          <div className="text-2xl md:text-3xl font-bold text-blue-600">
            {stats.totalCustomers}
          </div>
          <div className="text-gray-600 text-xs md:text-sm mt-1 leading-tight">Total Customers</div>
        </Card>

        <Card className="text-center !p-4 md:!p-6">
          <div className="text-2xl md:text-3xl font-bold text-green-600">
            {stats.totalAssignments}
          </div>
          <div className="text-gray-600 text-xs md:text-sm mt-1 leading-tight">Active Warranties</div>
        </Card>

        <Card className="text-center !p-4 md:!p-6">
          <div className="text-2xl md:text-3xl font-bold text-red-600">
            {stats.expiringThisWeek}
          </div>
          <div className="text-gray-600 text-xs md:text-sm mt-1 leading-tight">Expiring This Week</div>
        </Card>

        <Card className="text-center !p-4 md:!p-6">
          <div className="text-2xl md:text-3xl font-bold text-purple-600">
            {stats.pendingServices}
          </div>
          <div className="text-gray-600 text-xs md:text-sm mt-1 leading-tight">Pending Services</div>
        </Card>
      </div>

      {/* Insurance & PUC expiring cards */}
      <div className="grid grid-cols-2 gap-3 md:gap-4">
        <Card className="text-center !p-4 md:!p-6">
          <div className="text-2xl md:text-3xl font-bold text-purple-600">
            {insuranceExpiring}
          </div>
          <div className="text-gray-600 text-xs md:text-sm mt-1 leading-tight">
            Insurance Expiring (30 days)
          </div>
        </Card>

        <Card className="text-center !p-4 md:!p-6">
          <div className="text-2xl md:text-3xl font-bold text-emerald-600">
            {pucExpiring}
          </div>
          <div className="text-gray-600 text-xs md:text-sm mt-1 leading-tight">
            PUC Expiring (30 days)
          </div>
        </Card>
      </div>

      <Card title="Expiry Reminders" className="!p-4 md:!p-6">
        {/* Type tabs */}
        <div className="flex flex-wrap gap-2 mb-4">
          {typeTabs.map((tab) => (
            <button
              key={tab.id}
              onClick={() => handleTypeChange(tab.id)}
              className={`px-3 py-1.5 rounded-lg text-xs md:text-sm font-semibold transition ${
                typeFilter === tab.id
                  ? "bg-blue-600 text-white"
                  : "bg-gray-100 text-gray-700 hover:bg-gray-200"
              }`}
            >
              {tab.label}{" "}
              <span className="opacity-75">({typeCounts[tab.id]})</span>
            </button>
          ))}
        </div>

        <div className="flex flex-col sm:flex-row sm:justify-between sm:items-center mb-4 gap-3">
          <h3 className="text-base md:text-lg font-semibold">
            Reminders for next {filterDays} days
            <span className="ml-2 text-xs md:text-sm font-normal text-gray-500">
              ({filteredReminders.length} reminders)
            </span>
          </h3>

          <div className="flex gap-2">
            <Button
              onClick={() => handleFilterChange(7)}
              color={filterDays === 7 ? "blue" : "gray"}
              className="text-xs flex-1 sm:flex-none"
            >
              7 Days
            </Button>

            <Button
              onClick={() => handleFilterChange(15)}
              color={filterDays === 15 ? "blue" : "gray"}
              className="text-xs flex-1 sm:flex-none"
            >
              15 Days
            </Button>

            <Button
              onClick={() => handleFilterChange(30)}
              color={filterDays === 30 ? "blue" : "gray"}
              className="text-xs flex-1 sm:flex-none"
            >
              30 Days
            </Button>
          </div>
        </div>

        {filteredReminders.length === 0 ? (
          <div className="p-4 text-center text-gray-500 text-sm">
            No {typeFilter === "all" ? "items" : TYPE_META[typeFilter].label.toLowerCase()} expiring in the next {filterDays} days
          </div>
        ) : (
          <>
            {/* ── Desktop Table ─────────────────────────────────── */}
            <div className="hidden md:block overflow-x-auto">
              <table className="min-w-full divide-y divide-gray-200">
                <thead className="bg-gray-50">
                  <tr>
                    <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">
                      Customer
                    </th>
                    <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">
                      Type
                    </th>
                    <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">
                      Product
                    </th>
                    <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">
                      Expiry Date
                    </th>
                    <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">
                      Days Left
                    </th>
                    <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">
                      Status
                    </th>
                    <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">
                      Action
                    </th>
                  </tr>
                </thead>

                <tbody className="bg-white divide-y divide-gray-200">
                  {currentReminders.map((reminder) => (
                    <tr key={reminder.key} className="hover:bg-gray-50 transition-colors">
                      <td className="px-4 py-3 whitespace-nowrap">
                        <div>{reminder.customer_name}</div>
                        <div className="text-xs text-gray-500">
                          {reminder.vehicle_number}
                        </div>
                      </td>

                      <td className="px-4 py-3 whitespace-nowrap">
                        <span className={`px-2 py-1 text-xs rounded-full font-semibold ${TYPE_META[reminder.type].chip}`}>
                          {TYPE_META[reminder.type].label}
                        </span>
                      </td>

                      <td className="px-4 py-3 whitespace-nowrap">
                        {reminder.product_name}
                      </td>

                      <td className="px-4 py-3 whitespace-nowrap">
                        {formatDate(reminder.expiry_date)}
                      </td>

                      <td className="px-4 py-3 whitespace-nowrap">
                        <span className={`px-2 py-1 text-xs rounded-full ${daysBadgeClass(reminder.days_until_expiry)}`}>
                          {daysLabel(reminder.days_until_expiry)}
                        </span>
                      </td>

                      <td className="px-4 py-3 whitespace-nowrap">
                        {statusBadge(reminder)}
                      </td>

                      <td className="px-4 py-3 whitespace-nowrap">
                        <Button
                          onClick={() => handleSendReminder(reminder)}
                          color="blue"
                          className="text-xs py-1 px-2 flex items-center gap-1"
                          disabled={!meta.isOnline}
                        >
                          <WhatsAppIcon />
                          {meta.isOnline ? "Send Reminder" : "Offline"}
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* ── Mobile Card View ──────────────────────────────── */}
            <div className="md:hidden space-y-3">
              {currentReminders.map((reminder) => (
                <div
                  key={reminder.key}
                  className="bg-white border border-gray-200 rounded-xl p-4 shadow-sm"
                >
                  {/* Header: Customer + Days Badge */}
                  <div className="flex justify-between items-start gap-2 mb-3">
                    <div className="flex-1 min-w-0">
                      <div className="text-sm font-bold text-gray-900 truncate">
                        {reminder.customer_name}
                      </div>
                      <div className="text-xs text-gray-500 mt-0.5">
                        🚗 {reminder.vehicle_number}
                      </div>
                    </div>
                    <span
                      className={`px-2 py-1 text-xs rounded-full font-bold flex-shrink-0 ${daysBadgeClass(reminder.days_until_expiry)}`}
                    >
                      {daysLabel(reminder.days_until_expiry, true)}
                    </span>
                  </div>

                  {/* Product + Expiry */}
                  <div className="grid grid-cols-2 gap-2 mb-3 pb-3 border-b border-gray-100">
                    <div>
                      <div className="text-[10px] text-gray-400 font-bold uppercase tracking-wide">
                        <span className={`px-1.5 py-0.5 rounded ${TYPE_META[reminder.type].chip}`}>
                          {TYPE_META[reminder.type].label}
                        </span>
                      </div>
                      <div className="text-xs font-semibold text-gray-800 truncate mt-1">
                        {reminder.product_name}
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] text-gray-400 font-bold uppercase tracking-wide">
                        Expiry
                      </div>
                      <div className="text-xs font-semibold text-gray-800 mt-1">
                        {formatDate(reminder.expiry_date)}
                      </div>
                    </div>
                  </div>

                  {/* Status + Action */}
                  <div className="flex items-center justify-between gap-2">
                    {statusBadge(reminder)}

                    <button
                      onClick={() => handleSendReminder(reminder)}
                      disabled={!meta.isOnline}
                      className={`px-3 py-1.5 text-xs font-bold rounded-lg flex items-center gap-1 transition ${
                        meta.isOnline
                          ? "bg-blue-600 text-white hover:bg-blue-700 active:scale-95"
                          : "bg-gray-200 text-gray-400 cursor-not-allowed"
                      }`}
                    >
                      <WhatsAppIcon className="w-3.5 h-3.5" />
                      {meta.isOnline ? "Send" : "Offline"}
                    </button>
                  </div>
                </div>
              ))}
            </div>

            {/* ── Pagination Controls ──────────────────────────── */}
            {totalPages > 1 && (
              <div className="flex flex-col sm:flex-row items-center justify-between gap-4 mt-6 px-2">
                {/* Info: Showing X to Y of Z */}
                <div className="text-xs md:text-sm text-gray-700">
                  Showing <span className="font-medium">{indexOfFirstItem + 1}</span> to{" "}
                  <span className="font-medium">
                    {Math.min(indexOfLastItem, totalItems)}
                  </span>{" "}
                  of <span className="font-medium">{totalItems}</span> reminders
                </div>

                {/* Pagination Buttons */}
                <div className="flex items-center gap-1 flex-wrap justify-center">
                  {/* Previous Button */}
                  <button
                    onClick={goToPreviousPage}
                    disabled={currentPage === 1}
                    className={`px-2 md:px-3 py-1 rounded-md border ${
                      currentPage === 1
                        ? "bg-gray-100 text-gray-400 cursor-not-allowed"
                        : "bg-white text-gray-700 hover:bg-gray-50 border-gray-300"
                    }`}
                  >
                    <svg className="w-4 h-4 md:w-5 md:h-5" fill="currentColor" viewBox="0 0 20 20">
                      <path fillRule="evenodd" d="M12.707 5.293a1 1 0 010 1.414L9.414 10l3.293 3.293a1 1 0 01-1.414 1.414l-4-4a1 1 0 010-1.414l4-4a1 1 0 011.414 0z" clipRule="evenodd" />
                    </svg>
                  </button>

                  {/* Page Numbers */}
                  {getPageNumbers().map((page, index) => (
                    <button
                      key={index}
                      onClick={() => typeof page === "number" && goToPage(page)}
                      className={`min-w-[32px] h-8 md:min-w-[36px] md:h-9 px-2 md:px-3 rounded-md border text-xs md:text-sm font-bold ${
                        page === currentPage
                          ? "bg-blue-600 text-white border-blue-600"
                          : typeof page === "number"
                          ? "bg-white text-gray-700 hover:bg-gray-50 border-gray-300"
                          : "bg-white text-gray-700 border-transparent cursor-default"
                      }`}
                      disabled={typeof page !== "number"}
                    >
                      {page}
                    </button>
                  ))}

                  {/* Next Button */}
                  <button
                    onClick={goToNextPage}
                    disabled={currentPage === totalPages}
                    className={`px-2 md:px-3 py-1 rounded-md border ${
                      currentPage === totalPages
                        ? "bg-gray-100 text-gray-400 cursor-not-allowed"
                        : "bg-white text-gray-700 hover:bg-gray-50 border-gray-300"
                    }`}
                  >
                    <svg className="w-4 h-4 md:w-5 md:h-5" fill="currentColor" viewBox="0 0 20 20">
                      <path fillRule="evenodd" d="M7.293 14.707a1 1 0 010-1.414L10.586 10 7.293 6.707a1 1 0 011.414-1.414l4 4a1 1 0 010 1.414l-4 4a1 1 0 01-1.414 0z" clipRule="evenodd" />
                    </svg>
                  </button>
                </div>

                {/* Page Info (Mobile) */}
                <div className="text-xs text-gray-500 sm:hidden">
                  Page {currentPage} of {totalPages}
                </div>
              </div>
            )}
          </>
        )}
      </Card>
    </div>
  );
};

export default AdminDashboard;