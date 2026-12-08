import React, { useState, useEffect, useMemo } from 'react';
import { useUnifiedData } from '../../contexts/UnifiedDataContext';
import { COLLECTIONS } from '../../types';
import Card from '../common/Card';
import Button from '../common/Button';
import Input from '../common/Input';
import * as XLSX from 'xlsx';
import { auth } from '../../lib/firebase';

const PAGE_SIZE_OPTIONS = [10, 25, 50, 100];

const AI_FIELDS = [
  'product_id',
  'product_name',
  'product_type',
  'manufacturer',
  'warranty_period_months',
  'default_service_cycle_days',
];
const AI_REQUIRED_FIELDS = ['product_id', 'product_name', 'product_type'];

// Resize + compress an image in the browser and return a base64 data URL
// (max 800px on the longest side, JPEG ~75% quality => usually 50-100KB)
const compressImage = (file: File, maxSize = 800, quality = 0.75): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const scale = Math.min(1, maxSize / Math.max(img.width, img.height));
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(img.width * scale);
        canvas.height = Math.round(img.height * scale);
        const ctx = canvas.getContext('2d');
        if (!ctx) return reject(new Error('Canvas not supported'));
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL('image/jpeg', quality));
      };
      img.onerror = () => reject(new Error('Invalid image'));
      img.src = reader.result as string;
    };
    reader.onerror = () => reject(new Error('File read failed'));
    reader.readAsDataURL(file);
  });

const EMPTY_FORM = {
  id: '',
  product_id: '',
  product_name: '',
  product_type: '',
  manufacturer: '',
  warranty_period_months: 12,
  default_service_cycle_days: 180,
  image_url: ''
};

const ProductMaster: React.FC = () => {
  const {
    products,
    addItem,
    updateItem,
    deleteItem,
    loading,
    refreshData
  } = useUnifiedData();

  // ProductView + image_url (type file ma image_url nathi, etle ahi add karyu)
  type ProductRow = (typeof products)[number] & { image_url?: string };

  const [formData, setFormData] = useState({ ...EMPTY_FORM });

  const [isEditing, setIsEditing] = useState(false);
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [operationLoading, setOperationLoading] = useState(false);
  const [imageProcessing, setImageProcessing] = useState(false);

  // Image Preview (Lightbox) State
  const [previewImage, setPreviewImage] = useState<{ src: string; name: string } | null>(null);

  // Excel Import State
  const [importing, setImporting] = useState(false);
  const [importProgress, setImportProgress] = useState({ current: 0, total: 0 });

  // AI Photo Import State
  const [aiOpen, setAiOpen] = useState(false);
  const [aiPhotos, setAiPhotos] = useState<File[]>([]);
  const [aiRows, setAiRows] = useState<any[]>([]);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiSaving, setAiSaving] = useState(false);

  // Pagination State
  const [currentPage, setCurrentPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);

  const totalPages = Math.max(1, Math.ceil((products?.length || 0) / pageSize));

  useEffect(() => {
    if (currentPage > totalPages) {
      setCurrentPage(totalPages);
    }
  }, [totalPages, currentPage]);

  useEffect(() => {
    setCurrentPage(1);
  }, [pageSize]);

  // Close preview with Escape key + lock body scroll while preview is open
  useEffect(() => {
    if (!previewImage) return;

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPreviewImage(null);
    };
    window.addEventListener('keydown', onKeyDown);

    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    return () => {
      window.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = prevOverflow;
    };
  }, [previewImage]);

  const openPreview = (src: string, name: string) => setPreviewImage({ src, name });
  const closePreview = () => setPreviewImage(null);

  const paginatedProducts = useMemo<ProductRow[]>(() => {
    if (!products) return [];
    const start = (currentPage - 1) * pageSize;
    return ([...products] as ProductRow[]).slice(start, start + pageSize);
  }, [products, currentPage, pageSize]);

  const rangeStart = !products || products.length === 0 ? 0 : (currentPage - 1) * pageSize + 1;
  const rangeEnd = Math.min(currentPage * pageSize, products?.length || 0);

  const pageNumbers = useMemo(() => {
    const pages: (number | 'ellipsis')[] = [];
    const delta = 1;
    for (let i = 1; i <= totalPages; i++) {
      if (
        i === 1 ||
        i === totalPages ||
        (i >= currentPage - delta && i <= currentPage + delta)
      ) {
        pages.push(i);
      } else if (pages[pages.length - 1] !== 'ellipsis') {
        pages.push('ellipsis');
      }
    }
    return pages;
  }, [totalPages, currentPage]);

  const goToPage = (page: number) => {
    const clamped = Math.min(Math.max(page, 1), totalPages);
    setCurrentPage(clamped);
  };

  // ============================
  // Image select handler
  // ============================
  const handleImageChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    if (!file.type.startsWith('image/')) {
      setMessage({ type: 'error', text: 'Please select an image file' });
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      setMessage({ type: 'error', text: 'Image must be smaller than 5MB' });
      return;
    }

    setImageProcessing(true);
    try {
      const dataUrl = await compressImage(file);
      setFormData(prev => ({ ...prev, image_url: dataUrl }));
    } catch {
      setMessage({ type: 'error', text: 'Error while processing the image' });
    } finally {
      setImageProcessing(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setMessage(null);
    setSubmitting(true);

    try {
      if (!formData.product_id || !formData.product_name || !formData.product_type) {
        setMessage({ type: 'error', text: 'Please fill all required fields' });
        setSubmitting(false);
        return;
      }

      const payload = {
        product_id: formData.product_id,
        product_name: formData.product_name,
        product_type: formData.product_type,
        manufacturer: formData.manufacturer,
        warranty_period_months: Number(formData.warranty_period_months),
        default_service_cycle_days: Number(formData.default_service_cycle_days),
        image_url: formData.image_url
      };

      let result;

      if (isEditing) {
        result = await updateItem(COLLECTIONS.PRODUCTS, formData.id, payload);
      } else {
        result = await addItem(COLLECTIONS.PRODUCTS, payload);
      }

      if (result.success) {
        setMessage({
          type: 'success',
          text: isEditing ? 'Product updated successfully!' : 'Product added successfully!'
        });

        resetForm();

        await refreshData();

        setTimeout(() => setMessage(null), 3000);
      } else {
        setMessage({ type: 'error', text: `Error: ${result.error}` });
      }
    } catch (error: any) {
      setMessage({ type: 'error', text: `Error: ${error.message}` });
    } finally {
      setSubmitting(false);
    }
  };

  const handleEdit = (product: any) => {
    setFormData({
      id: product.id,
      product_id: product.product_id,
      product_name: product.product_name,
      product_type: product.product_type,
      manufacturer: product.manufacturer || '',
      warranty_period_months: product.warranty_period_months,
      default_service_cycle_days: product.default_service_cycle_days || 180,
      image_url: product.image_url || ''
    });
    setIsEditing(true);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleDelete = async (id: string) => {
    if (window.confirm('Delete this product?')) {
      setDeletingId(id);
      setOperationLoading(true);

      try {
        const result = await deleteItem(COLLECTIONS.PRODUCTS, id);

        if (result.success) {
          await refreshData();

          setMessage({ type: 'success', text: 'Product deleted successfully!' });
          setTimeout(() => setMessage(null), 3000);
        } else {
          setMessage({ type: 'error', text: `Error: ${result.error}` });
          setTimeout(() => setMessage(null), 3000);
        }
      } catch (error: any) {
        setMessage({ type: 'error', text: `Error: ${error.message}` });
        setTimeout(() => setMessage(null), 3000);
      } finally {
        setDeletingId(null);
        setOperationLoading(false);
      }
    }
  };

  const resetForm = () => {
    setFormData({ ...EMPTY_FORM });
    setIsEditing(false);
  };

  // ============================
  // Excel Import Handler
  // ============================
  const handleExcelImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    e.target.value = '';

    setImporting(true);
    setImportProgress({ current: 0, total: 0 });
    setMessage(null);

    try {
      const data = await file.arrayBuffer();
      const workbook = XLSX.read(data);
      const sheetName = workbook.SheetNames[0];
      const worksheet = workbook.Sheets[sheetName];
      const rows: any[] = XLSX.utils.sheet_to_json(worksheet);

      if (rows.length === 0) {
        setMessage({ type: 'error', text: '⚠️ Excel file ma koi data nathi.' });
        setImporting(false);
        return;
      }

      setImportProgress({ current: 0, total: rows.length });

      let successCount = 0;
      let failCount = 0;
      const errors: string[] = [];

      for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        setImportProgress({ current: i + 1, total: rows.length });

        const productId = String(row.product_id || row.productId || row.ProductID || row.id || '').trim();
        const productName = String(row.product_name || row.productName || row.ProductName || row.name || '').trim();
        const productType = String(row.product_type || row.productType || row.ProductType || row.type || '').trim();
        const manufacturer = String(row.manufacturer || row.Manufacturer || row.brand || '').trim();
        const warrantyPeriod = Number(row.warranty_period_months || row.warrantyPeriod || row.warranty || 12);
        const serviceCycle = Number(row.default_service_cycle_days || row.serviceCycle || row.service_cycle_days || 180);
        const imageUrl = String(row.image_url || row.imageUrl || row.photo || row.image || '').trim();

        if (!productId || !productName || !productType) {
          failCount++;
          errors.push(`Row ${i + 2}: Missing required fields (product_id, product_name, product_type)`);
          continue;
        }

        try {
          const result = await addItem(COLLECTIONS.PRODUCTS, {
            product_id: productId,
            product_name: productName,
            product_type: productType,
            manufacturer,
            warranty_period_months: isNaN(warrantyPeriod) ? 12 : warrantyPeriod,
            default_service_cycle_days: isNaN(serviceCycle) ? 180 : serviceCycle,
            image_url: imageUrl,
          });

          if (result.success) {
            successCount++;
          } else {
            failCount++;
            errors.push(`Row ${i + 2} (${productName}): ${result.error || 'Unknown error'}`);
          }
        } catch (err: any) {
          failCount++;
          errors.push(`Row ${i + 2} (${productName}): ${err?.message || 'Unknown error'}`);
        }
      }

      await refreshData();

      if (failCount === 0) {
        setMessage({ type: 'success', text: `✅ Badha ${successCount} products successfully import thaya!` });
      } else {
        setMessage({
          type: 'error',
          text: `⚠️ ${successCount} success, ${failCount} fail. ${errors.slice(0, 3).join(' | ')}${errors.length > 3 ? ' ...' : ''}`
        });
      }
    } catch (err) {
      console.error('Excel import error:', err);
      setMessage({ type: 'error', text: '❌ Excel file read karvama error aavyo.' });
    } finally {
      setImporting(false);
      setImportProgress({ current: 0, total: 0 });
    }
  };

  // ============================
  // AI Photo Import
  // ============================
  const fileToApiImage = async (file: File) => {
    const dataUrl = await compressImage(file, 1024, 0.8);
    return { data: dataUrl.split(',')[1], mediaType: 'image/jpeg' };
  };

  const handleAiExtract = async () => {
    if (!aiPhotos.length) return;
    setAiLoading(true);
    setMessage(null);
    try {
      const images = await Promise.all(aiPhotos.map(fileToApiImage));
      const token = await auth.currentUser?.getIdToken();
      if (!token) throw new Error('You are not logged in. Please log in again.');

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 90000);

      let res: Response;
      try {
        res = await fetch('/api/photo-to-products', {
          method: 'POST',
          signal: controller.signal,
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ images }),
        });
      } catch (e: any) {
        if (e?.name === 'AbortError') {
          throw new Error('The request timed out. Please try again with a smaller, clearer photo.');
        }
        throw e;
      } finally {
        clearTimeout(timer);
      }

      const json = await res.json().catch(() => ({ error: `Server error (${res.status})` }));
      if (!res.ok) {
        const details = Array.isArray(json.details) && json.details.length
          ? ` [${json.details.join(' | ')}]`
          : '';
        throw new Error((json.error || `Request failed (${res.status})`) + details);
      }

      const extracted: any[] = json.rows || [];

      // Jo ek j product hoy to pehli photo ne image_url tarike vaparo
      const thumb = extracted.length === 1 ? await compressImage(aiPhotos[0]) : '';

      setAiRows(
        extracted.map((r: any) => ({
          product_id: r.product_id || '',
          product_name: r.product_name || '',
          product_type: r.product_type || '',
          manufacturer: r.manufacturer || '',
          warranty_period_months: r.warranty_period_months || 12,
          default_service_cycle_days: r.default_service_cycle_days || 180,
          image_url: thumb,
        }))
      );

      if (extracted.length === 0) {
        setMessage({ type: 'error', text: '⚠️ No product found in the photo.' });
      }
    } catch (err: any) {
      setMessage({ type: 'error', text: `❌ AI error: ${err.message}` });
    } finally {
      setAiLoading(false);
    }
  };

  const editAiCell = (i: number, key: string, value: string) =>
    setAiRows(prev => prev.map((r, idx) => (idx === i ? { ...r, [key]: value } : r)));

  const removeAiRow = (i: number) =>
    setAiRows(prev => prev.filter((_, idx) => idx !== i));

  const handleAiSave = async () => {
    setAiSaving(true);
    let ok = 0;
    let fail = 0;

    try {
      for (const r of aiRows) {
        if (!r.product_id || !r.product_name || !r.product_type) {
          fail++;
          continue;
        }
        try {
          const result = await addItem(COLLECTIONS.PRODUCTS, {
            product_id: String(r.product_id).trim(),
            product_name: String(r.product_name).trim(),
            product_type: String(r.product_type).trim(),
            manufacturer: String(r.manufacturer || '').trim(),
            warranty_period_months: Number(r.warranty_period_months) || 12,
            default_service_cycle_days: Number(r.default_service_cycle_days) || 180,
            image_url: r.image_url || '',
          });
          if (result.success) ok++;
          else fail++;
        } catch {
          fail++;
        }
      }

      await refreshData();

      setMessage({
        type: fail ? 'error' : 'success',
        text: fail
          ? `⚠️ ${ok} saved, ${fail} failed (product_id / name / type may be empty)`
          : `✅ ${ok} products saved!`,
      });

      if (!fail) {
        setAiRows([]);
        setAiPhotos([]);
        setAiOpen(false);
      }
    } finally {
      setAiSaving(false);
    }
  };

  const handleAiDownloadExcel = () => {
    // image_url Excel ma nahi (base64 cell limit), etle khali
    const data = aiRows.map(r => ({
      product_id: r.product_id,
      product_name: r.product_name,
      product_type: r.product_type,
      manufacturer: r.manufacturer,
      warranty_period_months: r.warranty_period_months,
      default_service_cycle_days: r.default_service_cycle_days,
      image_url: '',
    }));
    const ws = XLSX.utils.json_to_sheet(data);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Products');
    XLSX.writeFile(wb, 'ai_products.xlsx');
  };

  // ============================
  // Download Sample Excel Template
  // ============================
  const downloadSampleExcel = () => {
    const sampleData = [
      {
        product_id: 'PROD001',
        product_name: 'Tank Testing Kit',
        product_type: 'Testing Equipment',
        manufacturer: 'Tank Corp',
        warranty_period_months: 12,
        default_service_cycle_days: 180,
        image_url: 'https://example.com/tank-kit.jpg',
      },
      {
        product_id: 'PROD002',
        product_name: 'Pressure Gauge',
        product_type: 'Instrument',
        manufacturer: 'Gauge Ltd',
        warranty_period_months: 24,
        default_service_cycle_days: 365,
        image_url: '',
      },
    ];

    const worksheet = XLSX.utils.json_to_sheet(sampleData);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, 'Products');
    XLSX.writeFile(workbook, 'sample_products.xlsx');
  };

  if (loading && products.length === 0) {
    return (
      <div className="text-center py-8">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600 mx-auto"></div>
        <p className="mt-2 text-gray-600">Loading product data...</p>
      </div>
    );
  }

  return (
    <div className="space-y-4 md:space-y-6 px-4 md:px-0">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <h1 className="text-xl md:text-3xl font-bold text-gray-800">Product Master</h1>

        {/* Excel Import Buttons */}
        <div className="flex gap-2">
          <button
            type="button"
            onClick={downloadSampleExcel}
            className="flex-1 sm:flex-none flex items-center justify-center gap-1.5 px-3 py-2 bg-gray-100 text-gray-700 rounded-lg hover:bg-gray-200 transition text-xs sm:text-sm font-medium"
          >
            📥 <span>Sample</span>
          </button>

          <label className={`flex-1 sm:flex-none flex items-center justify-center gap-1.5 px-3 py-2 bg-green-600 text-white rounded-lg hover:bg-green-700 transition text-xs sm:text-sm font-medium cursor-pointer ${importing ? 'opacity-60 cursor-not-allowed' : ''}`}>
            {importing ? (
              <>
                <svg className="animate-spin h-4 w-4" fill="none" viewBox="0 0 24 24">
                  <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                  <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" />
                </svg>
                {importProgress.total > 0
                  ? `${importProgress.current}/${importProgress.total}`
                  : 'Importing...'}
              </>
            ) : (
              <>📤 <span>Import</span></>
            )}
            <input
              type="file"
              accept=".xlsx,.xls,.csv"
              onChange={handleExcelImport}
              disabled={importing}
              className="hidden"
            />
          </label>

          {/* AI Photo Button */}
          <button
            type="button"
            onClick={() => setAiOpen(o => !o)}
            className="flex-1 sm:flex-none flex items-center justify-center gap-1.5 px-3 py-2 bg-purple-600 text-white rounded-lg hover:bg-purple-700 transition text-xs sm:text-sm font-medium"
          >
            📸 <span>AI Photo</span>
          </button>
        </div>
      </div>

      {message && (
        <div className={`p-3 rounded-lg text-sm break-words ${
          message.type === 'error' ? 'bg-red-100 text-red-800' : 'bg-green-100 text-green-800'
        }`}>
          {message.text}
        </div>
      )}

      {/* ============================ */}
      {/* AI Photo Import Panel        */}
      {/* ============================ */}
      {aiOpen && (
        <Card title="📸 Add Products from Photos" className="!p-4 md:!p-6">
          <div className="space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center gap-3">
              <input
                type="file"
                accept="image/*"
                multiple
                onChange={e => setAiPhotos(Array.from(e.target.files || []))}
                disabled={aiLoading || aiSaving}
                className="text-sm"
              />
              <Button
                type="button"
                color="blue"
                onClick={handleAiExtract}
                disabled={!aiPhotos.length || aiLoading || aiSaving}
              >
                {aiLoading ? '⏳ Reading photo...' : `✨ Extract details (${aiPhotos.length} photo${aiPhotos.length === 1 ? '' : 's'})`}
              </Button>
            </div>

            <p className="text-xs text-gray-500">
              Upload at most 5-6 photos at a time. If a photo contains a single product, the photo is saved with it.
            </p>

            {aiRows.length > 0 && (
              <>
                <p className="text-xs text-gray-500">
                  Review everything. A red cell is a required field that is empty. Fill it in, then save.
                </p>
                <div className="overflow-x-auto border rounded-lg">
                  <table className="min-w-full text-sm">
                    <thead className="bg-gray-50">
                      <tr>
                        {aiRows.some(r => r.image_url) && (
                          <th className="p-2 text-left text-xs text-gray-500">photo</th>
                        )}
                        {AI_FIELDS.map(h => (
                          <th key={h} className="p-2 text-left text-xs text-gray-500">{h}</th>
                        ))}
                        <th className="p-2"></th>
                      </tr>
                    </thead>
                    <tbody>
                      {aiRows.map((row, i) => (
                        <tr key={i} className="border-t">
                          {aiRows.some(r => r.image_url) && (
                            <td className="p-1">
                              {row.image_url ? (
                                <button
                                  type="button"
                                  onClick={() => openPreview(row.image_url, row.product_name || 'Product')}
                                  className="block cursor-zoom-in"
                                  title="Click to enlarge"
                                >
                                  <img
                                    src={row.image_url}
                                    alt="product"
                                    className="h-10 w-10 rounded object-cover border border-gray-200 hover:opacity-80 transition"
                                  />
                                </button>
                              ) : null}
                            </td>
                          )}
                          {AI_FIELDS.map(h => (
                            <td key={h} className="p-1">
                              <input
                                value={row[h] ?? ''}
                                onChange={e => editAiCell(i, h, e.target.value)}
                                className={`w-full min-w-[110px] border rounded px-2 py-1 ${
                                  AI_REQUIRED_FIELDS.includes(h) && !row[h]
                                    ? 'border-red-300 bg-red-50'
                                    : ''
                                }`}
                              />
                            </td>
                          ))}
                          <td className="p-1">
                            <button
                              type="button"
                              onClick={() => removeAiRow(i)}
                              className="text-red-600 hover:text-red-800 text-xs px-2"
                              title="Remove row"
                            >
                              ✕
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <div className="flex flex-col sm:flex-row gap-3 sm:justify-end">
                  <Button type="button" color="gray" onClick={handleAiDownloadExcel} disabled={aiSaving}>
                    ⬇️ Excel Download
                  </Button>
                  <Button type="button" color="blue" onClick={handleAiSave} disabled={aiSaving}>
                    {aiSaving ? 'Saving...' : '💾 Save products'}
                  </Button>
                </div>
              </>
            )}
          </div>
        </Card>
      )}

      <Card title={isEditing ? 'Edit Product' : 'Add New Product'} className="!p-4 md:!p-6">
        <form onSubmit={handleSave} className="grid grid-cols-1 md:grid-cols-3 gap-3 md:gap-4">
          <Input
            label="Product ID"
            name="product_id"
            value={formData.product_id}
            onChange={(e) => setFormData({ ...formData, [e.target.name]: e.target.value })}
            required
            disabled={submitting || operationLoading}
          />

          <Input
            label="Product Name"
            name="product_name"
            value={formData.product_name}
            onChange={(e) => setFormData({ ...formData, [e.target.name]: e.target.value })}
            required
            disabled={submitting || operationLoading}
          />

          <Input
            label="Product Type"
            name="product_type"
            value={formData.product_type}
            onChange={(e) => setFormData({ ...formData, [e.target.name]: e.target.value })}
            required
            disabled={submitting || operationLoading}
          />

          <Input
            label="Manufacturer"
            name="manufacturer"
            value={formData.manufacturer}
            onChange={(e) => setFormData({ ...formData, [e.target.name]: e.target.value })}
            disabled={submitting || operationLoading}
          />

          <Input
            label="Warranty Period (months)"
            name="warranty_period_months"
            value={formData.warranty_period_months.toString()}
            onChange={(e) => setFormData({ ...formData, [e.target.name]: Number(e.target.value) })}
            required
            type="number"
            disabled={submitting || operationLoading}
          />

          <Input
            label="Service Cycle (days)"
            name="default_service_cycle_days"
            value={formData.default_service_cycle_days.toString()}
            onChange={(e) => setFormData({ ...formData, [e.target.name]: Number(e.target.value) })}
            type="number"
            disabled={submitting || operationLoading}
          />

          {/* Product Photo */}
          <div className="md:col-span-3">
            <label className="block text-sm font-medium text-gray-700 mb-1">Product Photo</label>
            <div className="flex items-center gap-4">
              {formData.image_url ? (
                <button
                  type="button"
                  onClick={() => openPreview(formData.image_url, formData.product_name || 'Product')}
                  className="cursor-zoom-in"
                  title="Click to enlarge"
                >
                  <img
                    src={formData.image_url}
                    alt="Preview"
                    className="h-20 w-20 rounded-lg object-cover border border-gray-200 hover:opacity-80 transition"
                  />
                </button>
              ) : (
                <div className="h-20 w-20 rounded-lg bg-gray-100 border border-dashed border-gray-300 flex items-center justify-center text-2xl">
                  {imageProcessing ? (
                    <span className="inline-block animate-spin rounded-full h-5 w-5 border-b-2 border-blue-600"></span>
                  ) : (
                    '📷'
                  )}
                </div>
              )}

              <div className="flex flex-col gap-2">
                <label
                  className={`px-3 py-2 bg-blue-50 text-blue-700 rounded-lg text-sm font-medium cursor-pointer hover:bg-blue-100 transition text-center ${
                    submitting || operationLoading || imageProcessing ? 'opacity-60 cursor-not-allowed' : ''
                  }`}
                >
                  {imageProcessing ? 'Processing...' : formData.image_url ? 'Change Photo' : 'Upload Photo'}
                  <input
                    type="file"
                    accept="image/*"
                    onChange={handleImageChange}
                    disabled={submitting || operationLoading || imageProcessing}
                    className="hidden"
                  />
                </label>
                {formData.image_url && (
                  <button
                    type="button"
                    onClick={() => setFormData(prev => ({ ...prev, image_url: '' }))}
                    disabled={submitting || operationLoading}
                    className="px-3 py-2 bg-red-50 text-red-700 rounded-lg text-sm font-medium hover:bg-red-100 transition disabled:opacity-50"
                  >
                    Remove
                  </button>
                )}
              </div>
            </div>
          </div>

          <div className="md:col-span-3 flex flex-col sm:flex-row sm:justify-end gap-3">
            <Button type="submit" color="blue" disabled={submitting || operationLoading || imageProcessing}>
              {submitting ? (
                <>
                  <span className="inline-block animate-spin rounded-full h-4 w-4 border-b-2 border-white mr-2"></span>
                  {isEditing ? 'Updating...' : 'Adding...'}
                </>
              ) : isEditing ? 'Update Product' : 'Add Product'}
            </Button>

            <Button type="button" onClick={resetForm} color="gray" disabled={submitting || operationLoading}>
              Cancel
            </Button>
          </div>
        </form>
      </Card>

      <Card title="Product List" className="!p-4 md:!p-6">
        {/* Desktop Table View */}
        <div className="hidden md:block overflow-x-auto">
          <table className="min-w-full divide-y divide-gray-200">
            <thead className="bg-gray-50">
              <tr>
                <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Photo</th>
                <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">ID</th>
                <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Name</th>
                <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Type</th>
                <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Warranty</th>
                <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Assignments</th>
                <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Actions</th>
              </tr>
            </thead>
            <tbody className="bg-white divide-y divide-gray-200">
              {paginatedProducts.length > 0 ? (
                paginatedProducts.map((product) => (
                  <tr key={product.id} className="hover:bg-gray-50">
                    <td className="px-4 py-3">
                      {product.image_url ? (
                        <button
                          type="button"
                          onClick={() => openPreview(product.image_url as string, product.product_name)}
                          className="block cursor-zoom-in"
                          title="Click to enlarge"
                        >
                          <img
                            src={product.image_url}
                            alt={product.product_name}
                            className="h-12 w-12 rounded-lg object-cover border border-gray-200 hover:opacity-80 hover:shadow-md transition"
                          />
                        </button>
                      ) : (
                        <div className="h-12 w-12 rounded-lg bg-gray-100 flex items-center justify-center text-lg">📦</div>
                      )}
                    </td>
                    <td className="px-4 py-3 text-sm text-gray-900">{product.product_id}</td>
                    <td className="px-4 py-3 text-sm text-gray-900">{product.product_name}</td>
                    <td className="px-4 py-3 text-sm text-gray-900">{product.product_type}</td>
                    <td className="px-4 py-3 text-sm text-gray-900">{product.warranty_period_months} months</td>
                    <td className="px-4 py-3 text-sm text-gray-900">
                      <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-blue-100 text-blue-800">
                        {product.assignments?.length || 0}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-sm font-medium space-x-2">
                      <button
                        onClick={() => handleEdit(product)}
                        disabled={deletingId === product.id || operationLoading}
                        className="text-indigo-600 hover:text-indigo-900 disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        Edit
                      </button>
                      <button
                        onClick={() => handleDelete(product.id)}
                        disabled={deletingId === product.id || operationLoading}
                        className="text-red-600 hover:text-red-900 disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        {deletingId === product.id ? (
                          <span className="inline-flex items-center">
                            <span className="inline-block animate-spin rounded-full h-3 w-3 border-b-2 border-red-600 mr-1"></span>
                            Deleting...
                          </span>
                        ) : (
                          'Delete'
                        )}
                      </button>
                    </td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan={7} className="text-center py-8 text-gray-500">
                    No products found. Add your first product above.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {/* Mobile Card View */}
        <div className="md:hidden space-y-3">
          {paginatedProducts.length > 0 ? (
            paginatedProducts.map((product) => (
              <div key={product.id} className="bg-white border border-gray-200 rounded-xl p-4 shadow-sm">
                <div className="flex justify-between items-start mb-3">
                  {product.image_url ? (
                    <button
                      type="button"
                      onClick={() => openPreview(product.image_url as string, product.product_name)}
                      className="mr-3 flex-shrink-0 cursor-zoom-in"
                      title="Tap to enlarge"
                    >
                      <img
                        src={product.image_url}
                        alt={product.product_name}
                        className="h-14 w-14 rounded-lg object-cover border border-gray-200"
                      />
                    </button>
                  ) : (
                    <div className="h-14 w-14 rounded-lg bg-gray-100 flex items-center justify-center text-xl mr-3 flex-shrink-0">📦</div>
                  )}
                  <div className="flex-1 min-w-0">
                    <div className="text-sm font-bold text-gray-900 truncate">
                      {product.product_name}
                    </div>
                    <div className="text-xs text-gray-500 mt-0.5">
                      ID: {product.product_id}
                    </div>
                  </div>
                  <span className="ml-2 inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-blue-100 text-blue-800 flex-shrink-0">
                    {product.assignments?.length || 0} assign
                  </span>
                </div>

                <div className="grid grid-cols-2 gap-2 text-xs mb-3">
                  <div>
                    <div className="text-gray-400 font-medium uppercase">Type</div>
                    <div className="text-gray-700 font-semibold truncate">{product.product_type}</div>
                  </div>
                  <div>
                    <div className="text-gray-400 font-medium uppercase">Warranty</div>
                    <div className="text-gray-700 font-semibold">{product.warranty_period_months} months</div>
                  </div>
                  {product.manufacturer && (
                    <div className="col-span-2">
                      <div className="text-gray-400 font-medium uppercase">Manufacturer</div>
                      <div className="text-gray-700 font-semibold truncate">{product.manufacturer}</div>
                    </div>
                  )}
                </div>

                <div className="flex gap-2 pt-3 border-t border-gray-100">
                  <button
                    onClick={() => handleEdit(product)}
                    disabled={deletingId === product.id || operationLoading}
                    className="flex-1 px-3 py-2 text-xs font-bold text-indigo-700 bg-indigo-50 rounded-lg hover:bg-indigo-100 disabled:opacity-50 transition"
                  >
                    ✏️ Edit
                  </button>
                  <button
                    onClick={() => handleDelete(product.id)}
                    disabled={deletingId === product.id || operationLoading}
                    className="flex-1 px-3 py-2 text-xs font-bold text-red-700 bg-red-50 rounded-lg hover:bg-red-100 disabled:opacity-50 transition"
                  >
                    {deletingId === product.id ? (
                      <span className="inline-flex items-center justify-center">
                        <span className="inline-block animate-spin rounded-full h-3 w-3 border-b-2 border-red-600 mr-1"></span>
                        Deleting...
                      </span>
                    ) : (
                      '🗑️ Delete'
                    )}
                  </button>
                </div>
              </div>
            ))
          ) : (
            <div className="text-center py-8 text-gray-500 text-sm">
              No products found. Add your first product above.
            </div>
          )}
        </div>

        {/* Pagination Controls */}
        {products && products.length > 0 && (
          <div className="flex flex-col md:flex-row items-center justify-between gap-4 pt-6 mt-4 border-t border-gray-100">
            <div className="flex items-center gap-3 text-xs md:text-sm text-gray-500">
              <span>
                Showing <span className="font-semibold text-gray-700">{rangeStart}</span>–
                <span className="font-semibold text-gray-700">{rangeEnd}</span> of{' '}
                <span className="font-semibold text-gray-700">{products.length}</span>
              </span>
              <select
                value={pageSize}
                onChange={(e) => setPageSize(Number(e.target.value))}
                className="border border-gray-200 rounded-lg text-xs md:text-sm px-2 py-1.5 focus:outline-none focus:ring-2 focus:ring-blue-500"
              >
                {PAGE_SIZE_OPTIONS.map(size => (
                  <option key={size} value={size}>{size} / page</option>
                ))}
              </select>
            </div>

            <div className="flex items-center gap-1 flex-wrap justify-center">
              <button
                onClick={() => goToPage(1)}
                disabled={currentPage === 1}
                className="p-1.5 md:p-2 rounded-lg text-gray-500 hover:bg-gray-100 disabled:opacity-30 disabled:hover:bg-transparent transition-colors"
                title="First page"
              >
                <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 19l-7-7 7-7m8 14l-7-7 7-7" />
                </svg>
              </button>
              <button
                onClick={() => goToPage(currentPage - 1)}
                disabled={currentPage === 1}
                className="p-1.5 md:p-2 rounded-lg text-gray-500 hover:bg-gray-100 disabled:opacity-30 disabled:hover:bg-transparent transition-colors"
                title="Previous page"
              >
                <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
                </svg>
              </button>

              {pageNumbers.map((p, i) =>
                p === 'ellipsis' ? (
                  <span key={`ellipsis-${i}`} className="px-1 md:px-2 text-gray-400 select-none">…</span>
                ) : (
                  <button
                    key={p}
                    onClick={() => goToPage(p)}
                    className={`min-w-[32px] h-8 md:min-w-[36px] md:h-9 px-2 rounded-lg text-xs md:text-sm font-bold transition-colors ${
                      p === currentPage
                        ? 'bg-blue-600 text-white shadow-md shadow-blue-200'
                        : 'text-gray-600 hover:bg-gray-100'
                    }`}
                  >
                    {p}
                  </button>
                )
              )}

              <button
                onClick={() => goToPage(currentPage + 1)}
                disabled={currentPage === totalPages}
                className="p-1.5 md:p-2 rounded-lg text-gray-500 hover:bg-gray-100 disabled:opacity-30 disabled:hover:bg-transparent transition-colors"
                title="Next page"
              >
                <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
                </svg>
              </button>
              <button
                onClick={() => goToPage(totalPages)}
                disabled={currentPage === totalPages}
                className="p-1.5 md:p-2 rounded-lg text-gray-500 hover:bg-gray-100 disabled:opacity-30 disabled:hover:bg-transparent transition-colors"
                title="Last page"
              >
                <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 5l7 7-7 7M5 5l7 7-7 7" />
                </svg>
              </button>
            </div>
          </div>
        )}
      </Card>

      {/* ============================ */}
      {/* Image Preview Modal          */}
      {/* ============================ */}
      {previewImage && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4"
          onClick={closePreview}
          role="dialog"
          aria-modal="true"
          aria-label="Image preview"
        >
          <div
            className="relative max-w-full max-h-full flex flex-col items-center"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              onClick={closePreview}
              className="absolute -top-3 -right-3 h-9 w-9 rounded-full bg-white text-gray-800 shadow-lg flex items-center justify-center text-lg font-bold hover:bg-gray-100 transition z-10"
              title="Close"
              aria-label="Close preview"
            >
              ✕
            </button>
            <img
              src={previewImage.src}
              alt={previewImage.name}
              className="max-w-[92vw] max-h-[80vh] object-contain rounded-lg shadow-2xl bg-white"
            />
            {previewImage.name && (
              <p className="mt-3 text-white text-sm font-medium text-center break-words max-w-[92vw]">
                {previewImage.name}
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

export default ProductMaster;