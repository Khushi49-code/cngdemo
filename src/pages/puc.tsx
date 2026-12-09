// src/pages/puc.tsx
import { useState, useEffect, useMemo } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { db } from '../lib/firebase';
import {
  collection,
  getDocs,
  addDoc,
  updateDoc,
  deleteDoc,
  doc,
  query,
  where, // ✅ where is imported
} from 'firebase/firestore';
import MainLayout from '../components/layouts/MainLayout';

// ============================
// Types
// ============================
interface PucRecord {
  id: string;
  customerName: string;
  phone: string;
  vehicleNumber: string;
  carModel: string;
  fuelType: string;
  pucNumber: string;
  issueDate: string;   // YYYY-MM-DD
  expiryDate: string;  // YYYY-MM-DD
  amount: number;
  notes: string;
  createdAt?: string;
}

type FormState = Omit<PucRecord, 'id' | 'createdAt' | 'amount'> & { amount: string; validityMonths: string };
type Filter = 'all' | 'expiring' | 'expired' | 'active';

const FUEL_TYPES = ['CNG', 'Petrol', 'Diesel', 'Petrol + CNG', 'Electric'];
const VALIDITY_OPTIONS = [
  { value: '3', label: '3 Months' },
  { value: '6', label: '6 Months' },
  { value: '12', label: '1 Year' },
];

// ============================
// Helpers
// ============================
const toISODate = (d: Date) => {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
};

const addMonths = (isoDate: string, months: number) => {
  const d = new Date(isoDate + 'T00:00:00');
  const day = d.getDate();
  d.setMonth(d.getMonth() + months);
  if (d.getDate() < day) d.setDate(0);
  d.setDate(d.getDate() - 1);
  return toISODate(d);
};

const daysLeft = (expiryDate: string) => {
  if (!expiryDate) return 0;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const exp = new Date(expiryDate + 'T00:00:00');
  return Math.round((exp.getTime() - today.getTime()) / 86400000);
};

const getStatus = (expiryDate: string): 'expired' | 'expiring' | 'active' => {
  const left = daysLeft(expiryDate);
  if (left < 0) return 'expired';
  if (left <= 30) return 'expiring';
  return 'active';
};

const formatDate = (iso: string) => {
  if (!iso) return '-';
  const [y, m, d] = iso.split('-');
  return `${d}/${m}/${y}`;
};

const normalizePhone = (phone: string) => {
  const digits = phone.replace(/\D/g, '');
  if (digits.length === 10) return '91' + digits;
  return digits;
};

const emptyForm = (): FormState => {
  const today = toISODate(new Date());
  return {
    customerName: '',
    phone: '',
    vehicleNumber: '',
    carModel: '',
    fuelType: 'CNG',
    pucNumber: '',
    issueDate: today,
    expiryDate: addMonths(today, 6),
    amount: '',
    notes: '',
    validityMonths: '6',
  };
};

const STATUS_STYLES = {
  active:   { label: 'Valid',         badge: 'bg-green-100 text-green-700',  days: 'bg-green-50 text-green-700' },
  expiring: { label: 'Expiring Soon', badge: 'bg-amber-100 text-amber-700',  days: 'bg-amber-50 text-amber-700' },
  expired:  { label: 'Expired',       badge: 'bg-red-100 text-red-700',      days: 'bg-red-50 text-red-700' },
};

// ============================
// Page
// ============================
const PucPage = () => {
  const { user } = useAuth();

  const [records, setRecords] = useState<PucRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<Filter>('all');

  const [showModal, setShowModal] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [isRenewal, setIsRenewal] = useState(false);
  const [form, setForm] = useState<FormState>(emptyForm());
  const [saving, setSaving] = useState(false);

  const showMessage = (type: 'success' | 'error', text: string) => {
    setMessage({ type, text });
    setTimeout(() => setMessage(null), 4000);
  };

  // ── Load records ────────────────────────────────────────────────
  const loadRecords = async () => {
    if (!user) return; 

    setLoading(true);
    try {
      // ✅ Removed orderBy to prevent Index error, filtering only by user
      const q = query(
        collection(db, 'puc'),
        where("createdBy", "==", user.uid) 
      );
      
      const snap = await getDocs(q);
      const data = snap.docs.map(d => ({ id: d.id, ...d.data() } as PucRecord));
      
      // ✅ Sort in code instead of Firebase
      data.sort((a, b) => new Date(a.expiryDate).getTime() - new Date(b.expiryDate).getTime());
      
      setRecords(data);
    } catch (err) {
      console.error('Error loading PUC records:', err);
      showMessage('error', '❌ Failed to load PUC records.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadRecords();
  }, [user]);

  // ── Stats ───────────────────────────────────────────────────────
  const stats = useMemo(() => {
    let active = 0, expiring = 0, expired = 0;
    records.forEach(r => {
      const s = getStatus(r.expiryDate);
      if (s === 'active') active++;
      else if (s === 'expiring') expiring++;
      else expired++;
    });
    return { total: records.length, active, expiring, expired };
  }, [records]);

  // ── Filtered list ───────────────────────────────────────────────
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return records.filter(r => {
      const matchesSearch =
        !q ||
        r.customerName?.toLowerCase().includes(q) ||
        r.vehicleNumber?.toLowerCase().includes(q) ||
        r.phone?.includes(q) ||
        r.pucNumber?.toLowerCase().includes(q);
      const status = getStatus(r.expiryDate);
      const matchesFilter = filter === 'all' || status === filter;
      return matchesSearch && matchesFilter;
    });
  }, [records, search, filter]);

  // ── Form handlers ───────────────────────────────────────────────
  const openAddModal = () => {
    setEditingId(null);
    setIsRenewal(false);
    setForm(emptyForm());
    setShowModal(true);
  };

  const openEditModal = (r: PucRecord) => {
    setEditingId(r.id);
    setIsRenewal(false);
    setForm({
      customerName: r.customerName,
      phone: r.phone,
      vehicleNumber: r.vehicleNumber,
      carModel: r.carModel || '',
      fuelType: r.fuelType || 'CNG',
      pucNumber: r.pucNumber,
      issueDate: r.issueDate,
      expiryDate: r.expiryDate,
      amount: r.amount ? String(r.amount) : '',
      notes: r.notes || '',
      validityMonths: '6',
    });
    setShowModal(true);
  };

  const openRenewModal = (r: PucRecord) => {
    const today = toISODate(new Date());
    setEditingId(r.id);
    setIsRenewal(true);
    setForm({
      customerName: r.customerName,
      phone: r.phone,
      vehicleNumber: r.vehicleNumber,
      carModel: r.carModel || '',
      fuelType: r.fuelType || 'CNG',
      pucNumber: '',
      issueDate: today,
      expiryDate: addMonths(today, 6),
      amount: r.amount ? String(r.amount) : '',
      notes: r.notes || '',
      validityMonths: '6',
    });
    setShowModal(true);
  };

  const closeModal = () => {
    setShowModal(false);
    setEditingId(null);
    setIsRenewal(false);
  };

  const handleChange = (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => {
    const { name, value } = e.target;
    setForm(prev => {
      const next = { ...prev, [name]: value } as FormState;
      if (name === 'issueDate' || name === 'validityMonths') {
        const issue = name === 'issueDate' ? value : prev.issueDate;
        const months = Number(name === 'validityMonths' ? value : prev.validityMonths);
        if (issue) next.expiryDate = addMonths(issue, months);
      }
      if (name === 'vehicleNumber') next.vehicleNumber = value.toUpperCase();
      return next;
    });
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;

    if (!form.customerName.trim() || !form.vehicleNumber.trim() || !form.phone.trim()) {
      showMessage('error', '⚠️ Name, phone and vehicle number are required.');
      return;
    }
    if (!form.issueDate || !form.expiryDate) {
      showMessage('error', '⚠️ Issue date and expiry date are required.');
      return;
    }
    if (form.expiryDate < form.issueDate) {
      showMessage('error', '⚠️ Expiry date cannot be before issue date.');
      return;
    }

    setSaving(true);
    try {
      const payload = {
        customerName: form.customerName.trim(),
        phone: form.phone.trim(),
        vehicleNumber: form.vehicleNumber.trim().toUpperCase(),
        carModel: form.carModel.trim(),
        fuelType: form.fuelType,
        vehicleType: 'Car',
        pucNumber: form.pucNumber.trim(),
        issueDate: form.issueDate,
        expiryDate: form.expiryDate,
        amount: Number(form.amount) || 0,
        notes: form.notes.trim(),
        updatedAt: new Date().toISOString(),
        updatedBy: user.uid,
      };

      if (editingId) {
        await updateDoc(doc(db, 'puc', editingId), payload);
        showMessage('success', isRenewal ? '✅ PUC renewed successfully!' : '✅ PUC record updated!');
      } else {
        await addDoc(collection(db, 'puc'), {
          ...payload,
          createdAt: new Date().toISOString(),
          createdBy: user.uid, 
        });
        showMessage('success', '✅ PUC record added successfully!');
      }

      closeModal();
      loadRecords();
    } catch (err) {
      console.error('Error saving PUC:', err);
      showMessage('error', '❌ Error saving record.');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (r: PucRecord) => {
    if (!window.confirm(`Are you sure you want to delete the PUC record for "${r.vehicleNumber}"?`)) return;
    try {
      await deleteDoc(doc(db, 'puc', r.id));
      showMessage('success', '✅ Record deleted successfully!');
      loadRecords();
    } catch (err) {
      console.error('Error deleting PUC:', err);
      showMessage('error', '❌ Error deleting record.');
    }
  };

  // ── WhatsApp reminder ───────────────────────────────────────────
  const sendReminder = (r: PucRecord) => {
    const left = daysLeft(r.expiryDate);
    const when =
      left < 0
        ? `expired on ${formatDate(r.expiryDate)}`
        : left === 0
        ? 'expires today'
        : `will expire on ${formatDate(r.expiryDate)} (${left} days left)`;

    const text =
      `Hello ${r.customerName},\n\n` +
      `This is a reminder that the PUC certificate for your car ${r.vehicleNumber} ${when}.\n` +
      `Please renew it on time to avoid a fine.\n\n` +
      `- Clarivo CNG Business Solutions`;

    const phone = normalizePhone(r.phone);
    window.open(`https://wa.me/${phone}?text=${encodeURIComponent(text)}`, '_blank');
  };

  // ============================
  // UI
  // ============================
  const filterTabs: { id: Filter; label: string; count: number }[] = [
    { id: 'all',      label: 'All',           count: stats.total },
    { id: 'active',   label: 'Valid',         count: stats.active },
    { id: 'expiring', label: 'Expiring Soon', count: stats.expiring },
    { id: 'expired',  label: 'Expired',       count: stats.expired },
  ];

  const inputClass =
    'w-full px-3 py-2.5 border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none';

  return (
    <MainLayout>
      <div className="px-1 sm:px-0">

        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 mb-6">
          <div>
            <h1 className="text-2xl md:text-3xl font-bold text-gray-900">PUC Certificates</h1>
            <p className="text-sm text-gray-500 mt-1">Track car pollution certificates and renewal dates</p>
          </div>
          <button
            onClick={openAddModal}
            className="px-4 py-2.5 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition text-sm font-semibold flex items-center gap-2"
          >
            <span className="text-lg leading-none">+</span> Add PUC
          </button>
        </div>

        {/* Message */}
        {message && (
          <div className={`mb-5 px-4 py-3 rounded-lg text-sm font-medium border ${
            message.type === 'success'
              ? 'bg-green-50 text-green-700 border-green-200'
              : 'bg-red-50 text-red-700 border-red-200'
          }`}>
            {message.text}
          </div>
        )}

        {/* Stat cards */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 md:gap-4 mb-6">
          <div className="bg-white rounded-xl shadow-sm p-5 text-center">
            <div className="text-3xl font-bold text-blue-600">{stats.total}</div>
            <div className="text-sm text-gray-600 mt-1">Total PUC</div>
          </div>
          <div className="bg-white rounded-xl shadow-sm p-5 text-center">
            <div className="text-3xl font-bold text-green-600">{stats.active}</div>
            <div className="text-sm text-gray-600 mt-1">Valid</div>
          </div>
          <div className="bg-white rounded-xl shadow-sm p-5 text-center">
            <div className="text-3xl font-bold text-amber-500">{stats.expiring}</div>
            <div className="text-sm text-gray-600 mt-1">Expiring in 30 Days</div>
          </div>
          <div className="bg-white rounded-xl shadow-sm p-5 text-center">
            <div className="text-3xl font-bold text-red-600">{stats.expired}</div>
            <div className="text-sm text-gray-600 mt-1">Expired</div>
          </div>
        </div>

        {/* List card */}
        <div className="bg-white rounded-xl shadow-sm overflow-hidden">

          {/* Toolbar */}
          <div className="p-4 md:p-5 border-b flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="flex flex-wrap gap-2">
              {filterTabs.map(tab => (
                <button
                  key={tab.id}
                  onClick={() => setFilter(tab.id)}
                  className={`px-3.5 py-2 rounded-lg text-sm font-semibold transition ${
                    filter === tab.id
                      ? 'bg-blue-600 text-white'
                      : 'bg-gray-100 text-gray-700 hover:bg-gray-200'
                  }`}
                >
                  {tab.label} <span className="opacity-75">({tab.count})</span>
                </button>
              ))}
            </div>
            <input
              type="text"
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder="Search name, car number, phone..."
              className="w-full lg:w-72 px-3 py-2 border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none"
            />
          </div>

          {/* Content */}
          {loading ? (
            <div className="text-center py-14">
              <div className="inline-block animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600" />
              <p className="mt-3 text-gray-500 text-sm">Loading PUC records...</p>
            </div>
          ) : filtered.length === 0 ? (
            <div className="text-center py-14 px-4">
              <div className="text-5xl mb-3">🌿</div>
              <p className="text-gray-700 font-medium">
                {records.length === 0 ? 'No PUC records yet' : 'No records match your search'}
              </p>
              <p className="text-gray-400 text-sm mt-1">
                {records.length === 0 ? 'Add your first PUC certificate to start tracking expiry.' : 'Try a different filter or search term.'}
              </p>
              {records.length === 0 && (
                <button
                  onClick={openAddModal}
                  className="mt-4 px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition text-sm font-semibold"
                >
                  Add PUC
                </button>
              )}
            </div>
          ) : (
            <>
              {/* Desktop table */}
              <div className="hidden md:block overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-gray-50">
                    <tr className="text-left text-xs font-semibold text-gray-500 uppercase tracking-wider">
                      <th className="px-5 py-3">Customer</th>
                      <th className="px-5 py-3">Car</th>
                      <th className="px-5 py-3">PUC No.</th>
                      <th className="px-5 py-3">Expiry Date</th>
                      <th className="px-5 py-3">Days Left</th>
                      <th className="px-5 py-3">Status</th>
                      <th className="px-5 py-3">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {filtered.map(r => {
                      const status = getStatus(r.expiryDate);
                      const left = daysLeft(r.expiryDate);
                      const st = STATUS_STYLES[status];
                      return (
                        <tr key={r.id} className="hover:bg-gray-50 transition">
                          <td className="px-5 py-4">
                            <div className="font-medium text-gray-900">{r.customerName}</div>
                            <div className="text-xs text-gray-500">{r.phone}</div>
                          </td>
                          <td className="px-5 py-4">
                            <div className="font-semibold text-gray-900 tracking-wide">{r.vehicleNumber}</div>
                            <div className="text-xs text-gray-500">{[r.carModel, r.fuelType].filter(Boolean).join(' · ')}</div>
                          </td>
                          <td className="px-5 py-4 text-gray-700">{r.pucNumber || '-'}</td>
                          <td className="px-5 py-4 text-gray-900">{formatDate(r.expiryDate)}</td>
                          <td className="px-5 py-4">
                            <span className={`px-2.5 py-1 rounded-full text-xs font-semibold ${st.days}`}>
                              {left < 0 ? `${Math.abs(left)} days ago` : `${left} days`}
                            </span>
                          </td>
                          <td className="px-5 py-4">
                            <span className={`px-2.5 py-1 rounded-full text-xs font-semibold ${st.badge}`}>
                              {st.label}
                            </span>
                          </td>
                          <td className="px-5 py-4">
                            <div className="flex flex-wrap gap-1.5">
                              <button
                                onClick={() => sendReminder(r)}
                                className="px-2.5 py-1.5 text-xs bg-green-100 text-green-700 rounded-lg hover:bg-green-200 transition font-semibold"
                              >
                                WhatsApp
                              </button>
                              <button
                                onClick={() => openRenewModal(r)}
                                className="px-2.5 py-1.5 text-xs bg-blue-100 text-blue-700 rounded-lg hover:bg-blue-200 transition font-semibold"
                              >
                                Renew
                              </button>
                              <button
                                onClick={() => openEditModal(r)}
                                className="px-2.5 py-1.5 text-xs bg-gray-100 text-gray-700 rounded-lg hover:bg-gray-200 transition font-semibold"
                              >
                                Edit
                              </button>
                              <button
                                onClick={() => handleDelete(r)}
                                className="px-2.5 py-1.5 text-xs bg-red-100 text-red-700 rounded-lg hover:bg-red-200 transition font-semibold"
                              >
                                Delete
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {/* Mobile cards */}
              <div className="md:hidden divide-y divide-gray-100">
                {filtered.map(r => {
                  const status = getStatus(r.expiryDate);
                  const left = daysLeft(r.expiryDate);
                  const st = STATUS_STYLES[status];
                  return (
                    <div key={r.id} className="p-4">
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <div className="font-bold text-gray-900 tracking-wide">{r.vehicleNumber}</div>
                          <div className="text-sm text-gray-700">{r.customerName}</div>
                          <div className="text-xs text-gray-500">{r.phone}{(r.carModel || r.fuelType) ? ` · ${[r.carModel, r.fuelType].filter(Boolean).join(' · ')}` : ''}</div>
                        </div>
                        <span className={`px-2.5 py-1 rounded-full text-xs font-semibold whitespace-nowrap ${st.badge}`}>
                          {st.label}
                        </span>
                      </div>

                      <div className="mt-3 flex items-center justify-between text-sm">
                        <div className="text-gray-500">
                          Expires <span className="text-gray-900 font-medium">{formatDate(r.expiryDate)}</span>
                        </div>
                        <span className={`px-2.5 py-1 rounded-full text-xs font-semibold ${st.days}`}>
                          {left < 0 ? `${Math.abs(left)} days ago` : `${left} days left`}
                        </span>
                      </div>

                      <div className="mt-3 grid grid-cols-4 gap-1.5">
                        <button onClick={() => sendReminder(r)} className="py-2 text-xs bg-green-100 text-green-700 rounded-lg font-semibold">WhatsApp</button>
                        <button onClick={() => openRenewModal(r)} className="py-2 text-xs bg-blue-100 text-blue-700 rounded-lg font-semibold">Renew</button>
                        <button onClick={() => openEditModal(r)} className="py-2 text-xs bg-gray-100 text-gray-700 rounded-lg font-semibold">Edit</button>
                        <button onClick={() => handleDelete(r)} className="py-2 text-xs bg-red-100 text-red-700 rounded-lg font-semibold">Delete</button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </div>
      </div>

      {/* ============================
          Add / Edit / Renew Modal
      ============================ */}
      {showModal && (
        <div
          className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4"
          onClick={closeModal}
        >
          <div
            className="bg-white rounded-2xl max-w-xl w-full max-h-[92vh] flex flex-col shadow-2xl"
            onClick={e => e.stopPropagation()}
          >
            {/* Header */}
            <div className="px-6 py-4 border-b flex items-start justify-between">
              <div>
                <h2 className="text-lg font-bold text-gray-900">
                  {isRenewal ? 'Renew PUC' : editingId ? 'Edit PUC' : 'Add PUC'}
                </h2>
                <p className="text-xs text-gray-500 mt-0.5">
                  {isRenewal
                    ? `New certificate for ${form.vehicleNumber}`
                    : 'Expiry date is calculated from issue date and validity'}
                </p>
              </div>
              <button onClick={closeModal} className="text-gray-400 hover:text-gray-600 text-2xl leading-none">×</button>
            </div>

            {/* Body */}
            <form onSubmit={handleSave} className="flex flex-col flex-1 overflow-hidden">
              <div className="p-6 overflow-y-auto space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Customer Name <span className="text-red-500">*</span></label>
                    <input name="customerName" value={form.customerName} onChange={handleChange} className={inputClass} placeholder="Customer name" required />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Phone <span className="text-red-500">*</span></label>
                    <input name="phone" type="tel" value={form.phone} onChange={handleChange} className={inputClass} placeholder="10 digit mobile" required />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Car Number <span className="text-red-500">*</span></label>
                    <input name="vehicleNumber" value={form.vehicleNumber} onChange={handleChange} className={`${inputClass} uppercase`} placeholder="GJ05AB1234" required />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Car Model</label>
                    <input name="carModel" value={form.carModel} onChange={handleChange} className={inputClass} placeholder="e.g. Swift, Creta, Nexon" />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Fuel Type</label>
                    <select name="fuelType" value={form.fuelType} onChange={handleChange} className={inputClass}>
                      {FUEL_TYPES.map(t => <option key={t} value={t}>{t}</option>)}
                    </select>
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">PUC Certificate No.</label>
                    <input name="pucNumber" value={form.pucNumber} onChange={handleChange} className={inputClass} placeholder="Certificate number" />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Amount (₹)</label>
                    <input name="amount" type="number" min="0" value={form.amount} onChange={handleChange} className={inputClass} placeholder="0" />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 p-4 bg-blue-50 border border-blue-100 rounded-xl">
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Issue Date</label>
                    <input name="issueDate" type="date" value={form.issueDate} onChange={handleChange} className={inputClass} required />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Validity</label>
                    <select name="validityMonths" value={form.validityMonths} onChange={handleChange} className={inputClass}>
                      {VALIDITY_OPTIONS.map(v => <option key={v.value} value={v.value}>{v.label}</option>)}
                    </select>
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Expiry Date</label>
                    <input name="expiryDate" type="date" value={form.expiryDate} onChange={handleChange} className={inputClass} required />
                  </div>
                </div>

                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Notes</label>
                  <textarea name="notes" rows={2} value={form.notes} onChange={handleChange} className={`${inputClass} resize-y`} placeholder="Any extra details..." />
                </div>
              </div>

              {/* Footer */}
              <div className="px-6 py-4 border-t bg-gray-50 rounded-b-2xl flex justify-end gap-3">
                <button
                  type="button"
                  onClick={closeModal}
                  disabled={saving}
                  className="px-4 py-2 border border-gray-300 rounded-lg text-gray-700 hover:bg-gray-100 transition text-sm"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-5 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition text-sm font-semibold disabled:opacity-60"
                >
                  {saving ? 'Saving...' : isRenewal ? 'Save Renewal' : editingId ? 'Update' : 'Save'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </MainLayout>
  );
};

export default PucPage;