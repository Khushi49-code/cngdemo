// src/pages/insurance.tsx
import { useState, useEffect, useMemo, useRef } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { db, storage } from '../lib/firebase';
import {
  collection,
  getDocs,
  addDoc,
  updateDoc,
  deleteDoc,
  doc,
  query,
  orderBy,
} from 'firebase/firestore';
import { ref, uploadBytes, getDownloadURL, deleteObject } from 'firebase/storage';
import MainLayout from '../components/layouts/MainLayout';

// ============================
// Types
// ============================
interface InsuranceRecord {
  id: string;
  customerName: string;
  phone: string;
  vehicleNumber: string;
  carModel: string;
  fuelType: string;
  insuranceCompany: string;
  policyNumber: string;
  policyType: string;
  startDate: string;   // YYYY-MM-DD
  expiryDate: string;  // YYYY-MM-DD
  premium: number;
  idv: number;
  notes: string;
  photoUrl?: string;
  photoPath?: string;
  createdAt?: string;
}

type FormState = Omit<InsuranceRecord, 'id' | 'createdAt' | 'premium' | 'idv' | 'photoUrl' | 'photoPath'> & {
  premium: string;
  idv: string;
  validityMonths: string;
};
type Filter = 'all' | 'expiring' | 'expired' | 'active';

const FUEL_TYPES = ['CNG', 'Petrol', 'Diesel', 'Petrol + CNG', 'Electric'];
const POLICY_TYPES = ['Comprehensive', 'Third Party', 'Own Damage'];

// Aa fakt suggestions che (typing vakhte dropdown ma dekhase).
// User potanu koi pan company nu naam jate lakhi shake che.
const COMPANY_SUGGESTIONS = [
  'HDFC ERGO',
  'ICICI Lombard',
  'Bajaj Allianz',
  'Tata AIG',
  'New India Assurance',
  'United India',
  'National Insurance',
  'Oriental Insurance',
  'Reliance General',
  'SBI General',
  'Digit',
  'Acko',
];

const VALIDITY_OPTIONS = [
  { value: '12', label: '1 Year' },
  { value: '24', label: '2 Years' },
  { value: '36', label: '3 Years' },
];

const MAX_FILE_SIZE = 5 * 1024 * 1024; // 5MB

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
  if (d.getDate() < day) d.setDate(0); // month overflow (e.g. 31 Aug)
  d.setDate(d.getDate() - 1);          // valid up to the day before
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

const formatINR = (n: number) =>
  n ? '₹' + n.toLocaleString('en-IN') : '-';

const normalizePhone = (phone: string) => {
  const digits = phone.replace(/\D/g, '');
  if (digits.length === 10) return '91' + digits;
  return digits;
};

const isPdfPath = (path?: string) => !!path && path.toLowerCase().endsWith('.pdf');

const emptyForm = (): FormState => {
  const today = toISODate(new Date());
  return {
    customerName: '',
    phone: '',
    vehicleNumber: '',
    carModel: '',
    fuelType: 'CNG',
    insuranceCompany: '',
    policyNumber: '',
    policyType: 'Comprehensive',
    startDate: today,
    expiryDate: addMonths(today, 12),
    premium: '',
    idv: '',
    notes: '',
    validityMonths: '12',
  };
};

const STATUS_STYLES = {
  active:   { label: 'Active',        badge: 'bg-green-100 text-green-700', days: 'bg-green-50 text-green-700' },
  expiring: { label: 'Expiring Soon', badge: 'bg-amber-100 text-amber-700', days: 'bg-amber-50 text-amber-700' },
  expired:  { label: 'Expired',       badge: 'bg-red-100 text-red-700',     days: 'bg-red-50 text-red-700' },
};

const POLICY_STYLES: { [key: string]: string } = {
  'Comprehensive': 'bg-indigo-100 text-indigo-700',
  'Third Party':   'bg-gray-100 text-gray-700',
  'Own Damage':    'bg-purple-100 text-purple-700',
};

// ============================
// Page
// ============================
// ============================
// Company combobox (type karo ke list mathi select karo)
// ============================
const CompanyField = ({
  value,
  onChange,
  options,
  inputClass,
}: {
  value: string;
  onChange: (v: string) => void;
  options: string[];
  inputClass: string;
}) => {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  // Bahar click kare to dropdown band
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, []);

  const q = value.trim().toLowerCase();
  const matches = options.filter(o => !q || o.toLowerCase().includes(q));
  const exactMatch = options.some(o => o.toLowerCase() === q);
  const showCustom = q.length > 0 && !exactMatch;

  const pick = (v: string) => {
    onChange(v);
    setOpen(false);
  };

  return (
    <div ref={wrapRef} className="relative">
      <input
        name="insuranceCompany"
        value={value}
        onChange={e => {
          onChange(e.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onKeyDown={e => {
          if (e.key === 'Escape') setOpen(false);
          if (e.key === 'Enter' && open) {
            e.preventDefault();
            setOpen(false);
          }
        }}
        className={inputClass}
        placeholder="Company nu naam lakho ke select karo"
        autoComplete="off"
        required
      />

      {open && (matches.length > 0 || showCustom) && (
        <div className="absolute left-0 right-0 z-20 mt-1 bg-white border border-gray-200 rounded-xl shadow-lg max-h-56 overflow-y-auto py-1">
          {showCustom && (
            <button
              type="button"
              onMouseDown={e => e.preventDefault()}
              onClick={() => pick(value.trim())}
              className="w-full text-left px-3 py-2 text-sm text-blue-700 bg-blue-50 hover:bg-blue-100 font-medium border-b border-blue-100"
            >
              + Use "{value.trim()}"
            </button>
          )}
          {matches.map(o => (
            <button
              key={o}
              type="button"
              onMouseDown={e => e.preventDefault()}
              onClick={() => pick(o)}
              className={`w-full text-left px-3 py-2 text-sm hover:bg-gray-100 flex items-center justify-between ${
                o.toLowerCase() === q ? 'text-blue-700 font-semibold bg-gray-50' : 'text-gray-800'
              }`}
            >
              <span>{o}</span>
              {o.toLowerCase() === q && <span className="text-blue-600">✓</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
};

const InsurancePage = () => {
  const { user } = useAuth();

  const [records, setRecords] = useState<InsuranceRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<Filter>('all');

  const [showModal, setShowModal] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [isRenewal, setIsRenewal] = useState(false);
  const [form, setForm] = useState<FormState>(emptyForm());
  const [saving, setSaving] = useState(false);

  // Photo / PDF state
  const [photoFile, setPhotoFile] = useState<File | null>(null);
  const [photoPreview, setPhotoPreview] = useState('');
  const [existingPhoto, setExistingPhoto] = useState<{ url: string; path: string } | null>(null);
  const [keepExisting, setKeepExisting] = useState(true);

  const showMessage = (type: 'success' | 'error', text: string) => {
    setMessage({ type, text });
    setTimeout(() => setMessage(null), 4000);
  };

  // ── Load records ────────────────────────────────────────────────
  const loadRecords = async () => {
    setLoading(true);
    try {
      const snap = await getDocs(query(collection(db, 'insurance'), orderBy('expiryDate', 'asc')));
      setRecords(snap.docs.map(d => ({ id: d.id, ...d.data() } as InsuranceRecord)));
    } catch (err) {
      console.error('Error loading insurance records:', err);
      showMessage('error', '❌ Insurance records load karvama error aavyo.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadRecords();
  }, []);

  // ── Stats ───────────────────────────────────────────────────────
  const stats = useMemo(() => {
    let active = 0, expiring = 0, expired = 0, premium = 0;
    records.forEach(r => {
      const s = getStatus(r.expiryDate);
      if (s === 'active') active++;
      else if (s === 'expiring') expiring++;
      else expired++;
      premium += Number(r.premium) || 0;
    });
    return { total: records.length, active, expiring, expired, premium };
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
        r.policyNumber?.toLowerCase().includes(q) ||
        r.insuranceCompany?.toLowerCase().includes(q);
      const status = getStatus(r.expiryDate);
      const matchesFilter = filter === 'all' || status === filter;
      return matchesSearch && matchesFilter;
    });
  }, [records, search, filter]);

  // Company suggestions = default list + jetla company user e pehla type kari che
  const companyOptions = useMemo(() => {
    const set = new Set<string>(COMPANY_SUGGESTIONS);
    records.forEach(r => {
      if (r.insuranceCompany?.trim()) set.add(r.insuranceCompany.trim());
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [records]);

  // ── Photo helpers ───────────────────────────────────────────────
  const resetPhotoState = (r?: InsuranceRecord, keep = true) => {
    if (photoPreview) URL.revokeObjectURL(photoPreview);
    setPhotoFile(null);
    setPhotoPreview('');
    setExistingPhoto(r?.photoUrl && r.photoPath ? { url: r.photoUrl, path: r.photoPath } : null);
    setKeepExisting(keep);
  };

  const handlePhotoChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const isImage = file.type.startsWith('image/');
    if (!isImage && file.type !== 'application/pdf') {
      showMessage('error', '⚠️ Fakt photo ke PDF j upload kari shakay.');
      e.target.value = '';
      return;
    }
    if (file.size > MAX_FILE_SIZE) {
      showMessage('error', '⚠️ File 5MB thi nani hovi joiye.');
      e.target.value = '';
      return;
    }
    if (photoPreview) URL.revokeObjectURL(photoPreview);
    setPhotoFile(file);
    setPhotoPreview(isImage ? URL.createObjectURL(file) : '');
    e.target.value = '';
  };

  const removePhoto = () => {
    if (photoPreview) URL.revokeObjectURL(photoPreview);
    setPhotoFile(null);
    setPhotoPreview('');
    setKeepExisting(false);
  };

  // ── Form handlers ───────────────────────────────────────────────
  const recordToForm = (r: InsuranceRecord): FormState => ({
    customerName: r.customerName,
    phone: r.phone,
    vehicleNumber: r.vehicleNumber,
    carModel: r.carModel || '',
    fuelType: r.fuelType || 'CNG',
    insuranceCompany: r.insuranceCompany || '',
    policyNumber: r.policyNumber || '',
    policyType: r.policyType || 'Comprehensive',
    startDate: r.startDate,
    expiryDate: r.expiryDate,
    premium: r.premium ? String(r.premium) : '',
    idv: r.idv ? String(r.idv) : '',
    notes: r.notes || '',
    validityMonths: '12',
  });

  const openAddModal = () => {
    setEditingId(null);
    setIsRenewal(false);
    setForm(emptyForm());
    resetPhotoState();
    setShowModal(true);
  };

  const openEditModal = (r: InsuranceRecord) => {
    setEditingId(r.id);
    setIsRenewal(false);
    setForm(recordToForm(r));
    resetPhotoState(r);
    setShowModal(true);
  };

  // Renew = same record, new policy dates. Starts the day after the old expiry
  // if it hasn't expired yet (no gap in cover), otherwise starts today.
  const openRenewModal = (r: InsuranceRecord) => {
    const today = toISODate(new Date());
    let start = today;
    if (r.expiryDate && r.expiryDate >= today) {
      const next = new Date(r.expiryDate + 'T00:00:00');
      next.setDate(next.getDate() + 1);
      start = toISODate(next);
    }
    setEditingId(r.id);
    setIsRenewal(true);
    setForm({
      ...recordToForm(r),
      policyNumber: '',
      startDate: start,
      expiryDate: addMonths(start, 12),
      validityMonths: '12',
    });
    // Navi policy hoy etle juno photo replace thase (keep = false)
    resetPhotoState(r, false);
    setShowModal(true);
  };

  const closeModal = () => {
    resetPhotoState();
    setShowModal(false);
    setEditingId(null);
    setIsRenewal(false);
  };

  const handleChange = (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => {
    const { name, value } = e.target;
    setForm(prev => {
      const next = { ...prev, [name]: value } as FormState;
      // Auto-calculate expiry when start date or validity changes
      if (name === 'startDate' || name === 'validityMonths') {
        const start = name === 'startDate' ? value : prev.startDate;
        const months = Number(name === 'validityMonths' ? value : prev.validityMonths);
        if (start) next.expiryDate = addMonths(start, months);
      }
      if (name === 'vehicleNumber') next.vehicleNumber = value.toUpperCase();
      return next;
    });
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();

    if (!form.customerName.trim() || !form.vehicleNumber.trim() || !form.phone.trim()) {
      showMessage('error', '⚠️ Name, phone ane car number jaruri che.');
      return;
    }
    if (!form.insuranceCompany.trim()) {
      showMessage('error', '⚠️ Insurance company nu naam lakho.');
      return;
    }
    if (!form.startDate || !form.expiryDate) {
      showMessage('error', '⚠️ Start date ane expiry date jaruri che.');
      return;
    }
    if (form.expiryDate < form.startDate) {
      showMessage('error', '⚠️ Expiry date start date karta pehla na hoy.');
      return;
    }

    setSaving(true);
    try {
      // ── Photo upload ──
      let photoUrl = '';
      let photoPath = '';
      if (keepExisting && existingPhoto && !photoFile) {
        photoUrl = existingPhoto.url;
        photoPath = existingPhoto.path;
      }
      if (photoFile) {
        const safeName = photoFile.name.replace(/[^a-zA-Z0-9._-]/g, '_');
        photoPath = `insurance/${form.vehicleNumber.trim().toUpperCase()}/${Date.now()}_${safeName}`;
        const fileRef = ref(storage, photoPath);
        await uploadBytes(fileRef, photoFile);
        photoUrl = await getDownloadURL(fileRef);
      }

      const payload = {
        customerName: form.customerName.trim(),
        phone: form.phone.trim(),
        vehicleNumber: form.vehicleNumber.trim().toUpperCase(),
        vehicleType: 'Car',
        carModel: form.carModel.trim(),
        fuelType: form.fuelType,
        insuranceCompany: form.insuranceCompany.trim(),
        policyNumber: form.policyNumber.trim(),
        policyType: form.policyType,
        startDate: form.startDate,
        expiryDate: form.expiryDate,
        premium: Number(form.premium) || 0,
        idv: Number(form.idv) || 0,
        notes: form.notes.trim(),
        photoUrl,
        photoPath,
        updatedAt: new Date().toISOString(),
        updatedBy: user?.uid || '',
      };

      if (editingId) {
        await updateDoc(doc(db, 'insurance', editingId), payload);
        showMessage('success', isRenewal ? '✅ Policy renew thayi!' : '✅ Insurance record update thayo!');
      } else {
        await addDoc(collection(db, 'insurance'), {
          ...payload,
          createdAt: new Date().toISOString(),
          createdBy: user?.uid || '',
        });
        showMessage('success', '✅ Insurance record add thayo!');
      }

      // Juno photo replace/remove thayo hoy to Storage mathi delete karo
      if (existingPhoto && (photoFile || !keepExisting)) {
        try {
          await deleteObject(ref(storage, existingPhoto.path));
        } catch (delErr) {
          console.warn('Old photo delete failed:', delErr);
        }
      }

      closeModal();
      loadRecords();
    } catch (err) {
      console.error('Error saving insurance:', err);
      showMessage('error', '❌ Save karvama error aavyo.');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (r: InsuranceRecord) => {
    if (!window.confirm(`"${r.vehicleNumber}" nu insurance record delete karvu che?`)) return;
    try {
      await deleteDoc(doc(db, 'insurance', r.id));
      if (r.photoPath) {
        try {
          await deleteObject(ref(storage, r.photoPath));
        } catch (delErr) {
          console.warn('Photo delete failed:', delErr);
        }
      }
      showMessage('success', '✅ Record delete thayo!');
      loadRecords();
    } catch (err) {
      console.error('Error deleting insurance:', err);
      showMessage('error', '❌ Delete karvama error aavyo.');
    }
  };

  // ── WhatsApp reminder ───────────────────────────────────────────
  const sendReminder = (r: InsuranceRecord) => {
    const left = daysLeft(r.expiryDate);
    const when =
      left < 0
        ? `expired on ${formatDate(r.expiryDate)}`
        : left === 0
        ? 'expires today'
        : `will expire on ${formatDate(r.expiryDate)} (${left} days left)`;

    const text =
      `Hello ${r.customerName},\n\n` +
      `This is a reminder that the insurance policy${r.insuranceCompany ? ` (${r.insuranceCompany})` : ''} ` +
      `for your car ${r.vehicleNumber} ${when}.\n` +
      `Please renew it on time to stay covered.\n\n` +
      `- Clarivo CNG Business Solutions`;

    const phone = normalizePhone(r.phone);
    window.open(`https://wa.me/${phone}?text=${encodeURIComponent(text)}`, '_blank');
  };

  // ============================
  // UI
  // ============================
  const filterTabs: { id: Filter; label: string; count: number }[] = [
    { id: 'all',      label: 'All',           count: stats.total },
    { id: 'active',   label: 'Active',        count: stats.active },
    { id: 'expiring', label: 'Expiring Soon', count: stats.expiring },
    { id: 'expired',  label: 'Expired',       count: stats.expired },
  ];

  const inputClass =
    'w-full px-3 py-2.5 border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none';

  const hasPhotoToShow = !!photoFile || (!!existingPhoto && keepExisting);

  return (
    <MainLayout>
      <div className="px-1 sm:px-0">

        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 mb-6">
          <div>
            <h1 className="text-2xl md:text-3xl font-bold text-gray-900">Car Insurance</h1>
            <p className="text-sm text-gray-500 mt-1">Track car insurance policies and renewal dates</p>
          </div>
          <button
            onClick={openAddModal}
            className="px-4 py-2.5 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition text-sm font-semibold flex items-center gap-2"
          >
            <span className="text-lg leading-none">+</span> Add Policy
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
        <div className="grid grid-cols-2 lg:grid-cols-5 gap-3 md:gap-4 mb-6">
          <div className="bg-white rounded-xl shadow-sm p-5 text-center">
            <div className="text-3xl font-bold text-blue-600">{stats.total}</div>
            <div className="text-sm text-gray-600 mt-1">Total Policies</div>
          </div>
          <div className="bg-white rounded-xl shadow-sm p-5 text-center">
            <div className="text-3xl font-bold text-green-600">{stats.active}</div>
            <div className="text-sm text-gray-600 mt-1">Active</div>
          </div>
          <div className="bg-white rounded-xl shadow-sm p-5 text-center">
            <div className="text-3xl font-bold text-amber-500">{stats.expiring}</div>
            <div className="text-sm text-gray-600 mt-1">Expiring in 30 Days</div>
          </div>
          <div className="bg-white rounded-xl shadow-sm p-5 text-center">
            <div className="text-3xl font-bold text-red-600">{stats.expired}</div>
            <div className="text-sm text-gray-600 mt-1">Expired</div>
          </div>
          <div className="bg-white rounded-xl shadow-sm p-5 text-center col-span-2 lg:col-span-1">
            <div className="text-2xl font-bold text-purple-600">{formatINR(stats.premium) === '-' ? '₹0' : formatINR(stats.premium)}</div>
            <div className="text-sm text-gray-600 mt-1">Total Premium</div>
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
              placeholder="Search name, car no, policy no, company..."
              className="w-full lg:w-80 px-3 py-2 border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none"
            />
          </div>

          {/* Content */}
          {loading ? (
            <div className="text-center py-14">
              <div className="inline-block animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600" />
              <p className="mt-3 text-gray-500 text-sm">Loading insurance records...</p>
            </div>
          ) : filtered.length === 0 ? (
            <div className="text-center py-14 px-4">
              <div className="text-5xl mb-3">🛡️</div>
              <p className="text-gray-700 font-medium">
                {records.length === 0 ? 'No insurance policies yet' : 'No records match your search'}
              </p>
              <p className="text-gray-400 text-sm mt-1">
                {records.length === 0 ? 'Add your first policy to start tracking renewals.' : 'Try a different filter or search term.'}
              </p>
              {records.length === 0 && (
                <button
                  onClick={openAddModal}
                  className="mt-4 px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition text-sm font-semibold"
                >
                  Add Policy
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
                      <th className="px-5 py-3">Policy</th>
                      <th className="px-5 py-3">Premium</th>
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
                          <td className="px-5 py-4">
                            <div className="text-gray-900">{r.insuranceCompany || '-'}</div>
                            <div className="flex flex-wrap items-center gap-1.5 mt-0.5">
                              <span className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${POLICY_STYLES[r.policyType] || 'bg-gray-100 text-gray-700'}`}>
                                {r.policyType || '-'}
                              </span>
                              {r.policyNumber && <span className="text-xs text-gray-500">{r.policyNumber}</span>}
                              {r.photoUrl && (
                                <a
                                  href={r.photoUrl}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="text-xs text-blue-600 hover:underline font-semibold"
                                >
                                  📎 View
                                </a>
                              )}
                            </div>
                          </td>
                          <td className="px-5 py-4 text-gray-900">{formatINR(r.premium)}</td>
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
                          <div className="text-xs text-gray-500">
                            {r.phone}{(r.carModel || r.fuelType) ? ` · ${[r.carModel, r.fuelType].filter(Boolean).join(' · ')}` : ''}
                          </div>
                        </div>
                        <span className={`px-2.5 py-1 rounded-full text-xs font-semibold whitespace-nowrap ${st.badge}`}>
                          {st.label}
                        </span>
                      </div>

                      <div className="mt-3 text-sm text-gray-700">
                        {r.insuranceCompany || '-'}
                        <span className={`ml-2 px-1.5 py-0.5 rounded text-[10px] font-semibold ${POLICY_STYLES[r.policyType] || 'bg-gray-100 text-gray-700'}`}>
                          {r.policyType || '-'}
                        </span>
                        {r.premium ? <span className="ml-2 text-gray-500">{formatINR(r.premium)}</span> : null}
                      </div>

                      <div className="mt-2 flex items-center justify-between text-sm">
                        <div className="text-gray-500">
                          Expires <span className="text-gray-900 font-medium">{formatDate(r.expiryDate)}</span>
                        </div>
                        <span className={`px-2.5 py-1 rounded-full text-xs font-semibold ${st.days}`}>
                          {left < 0 ? `${Math.abs(left)} days ago` : `${left} days left`}
                        </span>
                      </div>

                      {r.photoUrl && (
                        <a
                          href={r.photoUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="mt-2 inline-block text-xs text-blue-600 font-semibold"
                        >
                          📎 View policy {isPdfPath(r.photoPath) ? 'PDF' : 'photo'}
                        </a>
                      )}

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
                  {isRenewal ? 'Renew Policy' : editingId ? 'Edit Policy' : 'Add Policy'}
                </h2>
                <p className="text-xs text-gray-500 mt-0.5">
                  {isRenewal
                    ? `New policy for ${form.vehicleNumber}`
                    : 'Expiry date is calculated from start date and validity'}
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

                  {/* Insurance Company: jate type karo ke list mathi select karo */}
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Insurance Company <span className="text-red-500">*</span></label>
                    <CompanyField
                      value={form.insuranceCompany}
                      onChange={v => setForm(prev => ({ ...prev, insuranceCompany: v }))}
                      options={companyOptions}
                      inputClass={inputClass}
                    />
                  </div>

                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Policy Number</label>
                    <input name="policyNumber" value={form.policyNumber} onChange={handleChange} className={inputClass} placeholder="Policy number" />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Policy Type</label>
                    <select name="policyType" value={form.policyType} onChange={handleChange} className={inputClass}>
                      {POLICY_TYPES.map(t => <option key={t} value={t}>{t}</option>)}
                    </select>
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Premium (₹)</label>
                    <input name="premium" type="number" min="0" value={form.premium} onChange={handleChange} className={inputClass} placeholder="0" />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">IDV (₹)</label>
                    <input name="idv" type="number" min="0" value={form.idv} onChange={handleChange} className={inputClass} placeholder="Insured declared value" />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 p-4 bg-blue-50 border border-blue-100 rounded-xl">
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Start Date</label>
                    <input name="startDate" type="date" value={form.startDate} onChange={handleChange} className={inputClass} required />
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

                {/* Photo / PDF upload */}
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Insurance Photo / PDF</label>

                  {hasPhotoToShow ? (
                    <div className="flex items-center gap-3 p-3 border border-gray-200 rounded-lg bg-gray-50">
                      {photoFile ? (
                        photoPreview ? (
                          <img src={photoPreview} alt="Preview" className="h-16 w-16 object-cover rounded-lg border" />
                        ) : (
                          <div className="h-16 w-16 flex items-center justify-center bg-red-50 text-red-600 rounded-lg text-xs font-bold">PDF</div>
                        )
                      ) : existingPhoto && isPdfPath(existingPhoto.path) ? (
                        <a href={existingPhoto.url} target="_blank" rel="noreferrer">
                          <div className="h-16 w-16 flex items-center justify-center bg-red-50 text-red-600 rounded-lg text-xs font-bold">PDF</div>
                        </a>
                      ) : existingPhoto ? (
                        <a href={existingPhoto.url} target="_blank" rel="noreferrer">
                          <img src={existingPhoto.url} alt="Policy" className="h-16 w-16 object-cover rounded-lg border" />
                        </a>
                      ) : null}

                      <div className="flex-1 min-w-0 text-sm text-gray-700 truncate">
                        {photoFile ? photoFile.name : 'Saved policy file (click to open)'}
                      </div>
                      <button
                        type="button"
                        onClick={removePhoto}
                        className="text-xs px-2.5 py-1.5 bg-red-100 text-red-700 rounded-lg font-semibold"
                      >
                        Remove
                      </button>
                    </div>
                  ) : (
                    <label className="flex flex-col items-center justify-center gap-1 px-4 py-5 border-2 border-dashed border-gray-300 rounded-lg cursor-pointer hover:border-blue-400 hover:bg-blue-50 transition text-sm text-gray-500">
                      <span className="text-2xl">📷</span>
                      <span>Photo / PDF select karo (max 5MB)</span>
                      <input type="file" accept="image/*,application/pdf" onChange={handlePhotoChange} className="hidden" />
                    </label>
                  )}

                  {isRenewal && existingPhoto && !photoFile && !keepExisting && (
                    <p className="text-xs text-gray-400 mt-1">Navi policy no photo upload karo. Juno photo replace thai jashe.</p>
                  )}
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

export default InsurancePage;