import { useEffect, useMemo, useState, type FormEvent } from "react";
import { Check, ChevronDown, ImagePlus, Pencil, Plus, Search, Sparkles, Tag, Trash2 } from "lucide-react";
import { useCurrency } from "../app/currency";
import type { MenuCategory, MenuProduct } from "./models";

type DiscountInput = {
  kind: "percent" | "amount";
  value: number;
  reason: string;
  startsOn: string;
  endsOn: string;
  startsAt: string;
  endsAt: string;
  recurrence: "once" | "daily" | "weekly";
  weekdays: number[];
  active: boolean;
};

type ProductInput = {
  name: string;
  description: string;
  categoryId: string;
  price: number;
  emoji: string;
  fulfillment: "kitchen" | "waiter";
  images?: File[];
  removeImages?: boolean;
};

type Props = {
  categories: MenuCategory[];
  products: MenuProduct[];
  onAddCategory: (name: string) => Promise<void>;
  onAddProduct: (product: ProductInput) => Promise<void>;
  onEditProduct: (productId: string, product: ProductInput) => Promise<void>;
  onDeleteProduct: (productId: string) => Promise<void>;
  onToggleAvailability: (productId: string) => Promise<void>;
  onSaveDiscount: (productId: string, discount: DiscountInput) => Promise<void>;
  onDeleteDiscount: (productId: string) => Promise<void>;
  onPreview: () => void;
  canManage: boolean;
};

const localToday = () => {
  const date = new Date();
  date.setMinutes(date.getMinutes() - date.getTimezoneOffset());
  return date.toISOString().slice(0, 10);
};
const weekDays = ["Lu", "Ma", "Mi", "Ju", "Vi", "Sá", "Do"];
const discountReasons = [
  "Promoción especial",
  "Navidad",
  "Año Nuevo",
  "Aniversario",
  "Halloween",
  "Black Friday",
  "Día de la Madre",
  "Día del Padre",
  "San Valentín",
  "Semana Santa",
  "Vacaciones",
  "Happy hour",
  "Producto del día",
  "Liquidación",
];

function MenuManagement({ categories, products, onAddCategory, onAddProduct, onEditProduct, onDeleteProduct, onToggleAvailability, onSaveDiscount, onDeleteDiscount, onPreview, canManage }: Props) {
  const { formatMoney } = useCurrency();
  const [activeCategory, setActiveCategory] = useState("all");
  const [search, setSearch] = useState("");
  const [categoryName, setCategoryName] = useState("");
  const [productName, setProductName] = useState("");
  const [productDescription, setProductDescription] = useState("");
  const [productPrice, setProductPrice] = useState("");
  const [productCategory, setProductCategory] = useState(categories[0]?.id ?? "");
  const [productEmoji, setProductEmoji] = useState("🍽️");
  const [productFulfillment, setProductFulfillment] = useState<"kitchen" | "waiter">("kitchen");
  const [productImages, setProductImages] = useState<File[]>([]);
  const [removeImages, setRemoveImages] = useState(false);
  const [editingProduct, setEditingProduct] = useState<MenuProduct | null>(null);
  const [formError, setFormError] = useState("");
  const [showCategoryForm, setShowCategoryForm] = useState(false);
  const [showProductForm, setShowProductForm] = useState(false);
  const [discountProductId, setDiscountProductId] = useState<string | null>(null);
  const [discountKind, setDiscountKind] = useState<"percent" | "amount">("percent");
  const [discountValue, setDiscountValue] = useState("");
  const [discountReason, setDiscountReason] = useState("Promoción especial");
  const [customDiscountReason, setCustomDiscountReason] = useState("");
  const [discountStartsOn, setDiscountStartsOn] = useState(localToday);
  const [discountEndsOn, setDiscountEndsOn] = useState(localToday);
  const [discountStartsAt, setDiscountStartsAt] = useState("09:00");
  const [discountEndsAt, setDiscountEndsAt] = useState("17:00");
  const [discountRecurrence, setDiscountRecurrence] = useState<"once" | "daily" | "weekly">("once");
  const [discountWeekdays, setDiscountWeekdays] = useState<number[]>([0, 1, 2, 3, 4, 5, 6]);
  const [discountActive, setDiscountActive] = useState(true);
  const imagePreviews = useMemo(() => productImages.map((image) => URL.createObjectURL(image)), [productImages]);

  useEffect(() => {
    if (!productCategory && categories.length) setProductCategory(categories[0].id);
  }, [categories, productCategory]);

  useEffect(() => () => {
    imagePreviews.forEach((image) => URL.revokeObjectURL(image));
  }, [imagePreviews]);

  const visibleProducts = useMemo(() => {
    const query = search.trim().toLocaleLowerCase("es");
    return products.filter((product) => {
      const category = categories.find((item) => item.id === product.categoryId)?.name ?? "";
      const matchesCategory = activeCategory === "all" || product.categoryId === activeCategory;
      const matchesSearch = !query || `${product.name} ${product.description} ${category}`.toLocaleLowerCase("es").includes(query);
      return matchesCategory && matchesSearch;
    });
  }, [activeCategory, categories, products, search]);

  const submitCategory = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const name = categoryName.trim();
    if (!name) return;
    try {
      await onAddCategory(name);
      setCategoryName("");
      setShowCategoryForm(false);
      setFormError("");
    } catch (error) {
      setFormError(error instanceof Error ? error.message : "No se pudo crear la categoría.");
    }
  };

  const resetProductForm = () => {
    setEditingProduct(null);
    setProductName("");
    setProductDescription("");
    setProductPrice("");
    setProductEmoji("🍽️");
    setProductFulfillment("kitchen");
    setProductImages([]);
    setRemoveImages(false);
    setFormError("");
  };

  const editProduct = (product: MenuProduct) => {
    setEditingProduct(product);
    setProductName(product.name);
    setProductDescription(product.description);
    setProductPrice((product.basePrice ?? product.price).toFixed(2));
    setProductCategory(product.categoryId);
    setProductEmoji(product.emoji);
    setProductFulfillment(product.fulfillment ?? "kitchen");
    setProductImages([]);
    setRemoveImages(false);
    setShowProductForm(true);
    setFormError("");
  };

  const submitProduct = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const price = Number(productPrice);
    if (!productName.trim() || !productCategory || !Number.isFinite(price) || price <= 0) return;
    const product: ProductInput = {
      name: productName.trim(),
      description: productDescription.trim(),
      categoryId: productCategory,
      price,
      emoji: productEmoji,
      fulfillment: productFulfillment,
      images: productImages,
      removeImages,
    };
    try {
      if (editingProduct) await onEditProduct(editingProduct.id, product);
      else await onAddProduct(product);
      resetProductForm();
      setShowProductForm(false);
    } catch (error) {
      setFormError(error instanceof Error ? error.message : "No se pudo guardar el producto.");
    }
  };

  const openDiscount = (product: MenuProduct) => {
    const discount = product.discount;
    setDiscountProductId(product.id);
    setDiscountKind(discount?.kind ?? "percent");
    setDiscountValue(discount ? String(discount.value) : "");
    setDiscountReason(discount && discountReasons.includes(discount.reason) ? discount.reason : discount ? "__other__" : "Promoción especial");
    setCustomDiscountReason(discount && !discountReasons.includes(discount.reason) ? discount.reason : "");
    setDiscountStartsOn(discount?.startsOn ?? localToday());
    setDiscountEndsOn(discount?.endsOn ?? localToday());
    setDiscountStartsAt(discount?.startsAt ?? "09:00");
    setDiscountEndsAt(discount?.endsAt ?? "17:00");
    setDiscountRecurrence(discount?.recurrence ?? "once");
    setDiscountWeekdays(discount?.weekdays ?? [0, 1, 2, 3, 4, 5, 6]);
    setDiscountActive(discount?.active ?? true);
    setFormError("");
  };

  const submitDiscount = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!discountProductId) return;
    const value = Number(discountValue);
    if (!Number.isFinite(value) || value <= 0 || (discountKind === "percent" && value > 100)) {
      setFormError(discountKind === "percent" ? "El porcentaje debe estar entre 0 y 100." : "Escribe un descuento mayor que cero.");
      return;
    }
    const reason = discountReason === "__other__" ? customDiscountReason.trim() : discountReason;
    if (!reason || reason.length > 80) {
      setFormError("Escribe un motivo de hasta 80 caracteres.");
      return;
    }
    if (discountRecurrence === "weekly" && !discountWeekdays.length) {
      setFormError("Selecciona al menos un día para la promoción semanal.");
      return;
    }
    try {
      await onSaveDiscount(discountProductId, {
        kind: discountKind,
        value,
        reason,
        startsOn: discountStartsOn,
        endsOn: discountEndsOn,
        startsAt: discountStartsAt,
        endsAt: discountEndsAt,
        recurrence: discountRecurrence,
        weekdays: discountWeekdays,
        active: discountActive,
      });
      setDiscountProductId(null);
      setFormError("");
    } catch (error) {
      setFormError(error instanceof Error ? error.message : "No se pudo guardar la promoción.");
    }
  };

  const editingImageUrls = editingProduct
    ? editingProduct.imageUrls?.length
      ? editingProduct.imageUrls
      : editingProduct.imageUrl
        ? [editingProduct.imageUrl]
        : []
    : [];
  const visibleImagePreviews = [
    ...(removeImages ? [] : editingImageUrls),
    ...imagePreviews,
  ];

  return (
    <div className="page-content menu-management">
      <div className="page-heading">
        <div><div className="eyebrow">CATÁLOGO DEL RESTAURANTE</div><h1>Tu menú, a tu manera</h1><p>Crea categorías, encuentra productos rápido y controla qué está disponible.</p></div>
        <button className="button button-dark" onClick={onPreview}><Sparkles size={16} /> Ver menú de cliente</button>
      </div>

      <div className="menu-toolbar">
        <label className="menu-search">
          <Search size={17} />
          <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Buscar por producto o categoría..." aria-label="Buscar productos" />
          {search && <button type="button" onClick={() => setSearch("")} aria-label="Limpiar búsqueda">×</button>}
        </label>
        {canManage && <button className="button button-dark" onClick={() => { resetProductForm(); setShowProductForm((open) => !open); }}><Plus size={16} /> Nuevo producto</button>}
      </div>

      {canManage && showProductForm && (
        <form className="product-create-form" onSubmit={submitProduct}>
          <div className="product-create-heading"><div><strong>{editingProduct ? "Editar producto" : "Agregar un producto"}</strong><span>Define lo que verá el cliente y si se prepara en cocina o se entrega directamente.</span></div><button type="button" className="icon-button" onClick={() => { setShowProductForm(false); resetProductForm(); }} aria-label="Cerrar formulario">×</button></div>
          <div className="product-form-fields">
            <label>Nombre<input autoFocus value={productName} onChange={(event) => setProductName(event.target.value)} placeholder="Ej. Ravioles de ricotta" required /></label>
            <label>Categoría<select value={productCategory} onChange={(event) => setProductCategory(event.target.value)} required>{categories.map((category) => <option value={category.id} key={category.id}>{category.name}</option>)}</select></label>
            <label>Precio<input type="number" min="0.01" step="0.01" value={productPrice} onChange={(event) => setProductPrice(event.target.value)} placeholder="0.00" required /></label>
            <label>Preparación<select value={productFulfillment} onChange={(event) => setProductFulfillment(event.target.value === "waiter" ? "waiter" : "kitchen")}><option value="kitchen">Cocina · requiere preparación</option><option value="waiter">Mesero · entrega directa</option></select></label>
            <label className="product-description-field">Descripción para el menú móvil<input value={productDescription} onChange={(event) => setProductDescription(event.target.value)} placeholder="Ingredientes o una descripción breve" /></label>
            <label>Ícono alternativo<input value={productEmoji} onChange={(event) => setProductEmoji(event.target.value)} maxLength={8} /></label>
            <label className="product-image-field"><span>Imágenes del producto (máximo 5)</span><span className="product-image-picker"><ImagePlus size={15} />{productImages.length ? `${productImages.length} imagen(es) seleccionada(s)` : "Elegir imágenes"}<input type="file" accept="image/png,image/jpeg,image/gif,image/webp" multiple onChange={(event) => {
              const files = Array.from(event.target.files ?? []);
              const existingCount = removeImages ? 0 : editingImageUrls.length;
              if (files.some((file) => file.size > 5 * 1024 * 1024)) {
                setFormError("Cada imagen debe pesar 5 MB o menos.");
                event.target.value = "";
                return;
              }
              if (existingCount + files.length > 5) {
                setFormError("Puedes cargar hasta 5 imágenes por producto. Quita las actuales para reemplazarlas.");
                event.target.value = "";
                return;
              }
              setProductImages(files);
              setRemoveImages(false);
              setFormError("");
            }} /></span>{visibleImagePreviews.length > 0 && <span className="image-edit-preview">{visibleImagePreviews.map((src, index) => <img src={src} alt={`Vista previa ${index + 1} del producto`} key={`${src}-${index}`} />)}<button type="button" className="button button-light button-small" onClick={(event) => { event.preventDefault(); setProductImages([]); setRemoveImages(true); }}>Quitar todas</button></span>}</label>
          </div>
          {formError && <p className="form-error" role="alert">{formError}</p>}
          <div className="product-form-actions"><button type="button" className="button button-light" onClick={() => { setShowProductForm(false); resetProductForm(); }}>Cancelar</button><button type="submit" className="button button-dark"><Check size={14} /> {editingProduct ? "Guardar cambios" : "Agregar a la carta"}</button></div>
        </form>
      )}

      <section className="category-section">
        <div className="category-toolbar">
          <div><span className="eyebrow">CATEGORÍAS</span><p>Ordena tu carta para que tus clientes encuentren lo que buscan.</p></div>
          {canManage && <button className="category-add-button" onClick={() => setShowCategoryForm((open) => !open)}><Plus size={14} /> Nueva categoría</button>}
        </div>
        {canManage && showCategoryForm && <form className="category-create-form" onSubmit={submitCategory}><input autoFocus value={categoryName} onChange={(event) => setCategoryName(event.target.value)} placeholder="Nombre de la nueva categoría" aria-label="Nombre de categoría" required /><button className="button button-dark button-small" type="submit"><Check size={14} /> Crear categoría</button></form>}
        {formError && !showProductForm && <p className="form-error" role="alert">{formError}</p>}
        <div className="category-tabs" role="tablist" aria-label="Filtrar por categoría">
          <button className={activeCategory === "all" ? "selected" : ""} onClick={() => setActiveCategory("all")} role="tab" aria-selected={activeCategory === "all"}>Todos <span>{products.length}</span></button>
          {categories.map((category) => <button key={category.id} className={activeCategory === category.id ? "selected" : ""} onClick={() => setActiveCategory(category.id)} role="tab" aria-selected={activeCategory === category.id}>{category.name}<span>{products.filter((product) => product.categoryId === category.id).length}</span></button>)}
          <button className="category-tab-more" aria-label="Más categorías"><ChevronDown size={15} /></button>
        </div>
      </section>

      <section className="catalog-section">
        <div className="catalog-heading"><div><h2>{activeCategory === "all" ? "Todos los productos" : categories.find((item) => item.id === activeCategory)?.name}</h2><p>{visibleProducts.length} {visibleProducts.length === 1 ? "producto" : "productos"}{search ? ` para “${search}”` : ""}</p></div><span className="availability-legend"><i /> Disponible <i className="unavailable-dot" /> Agotado</span></div>
        {visibleProducts.length ? <div className="catalog-grid">{visibleProducts.map((product) => {
          const basePrice = product.basePrice ?? product.price;
          const discount = product.discount;
          return <article className={`catalog-card ${product.available ? "" : "product-unavailable"}`} key={product.id}>
            <div className="catalog-card-image">{product.imageUrl ? <img src={product.imageUrl} alt={product.name} /> : <span>{product.emoji}</span>}{canManage && <button className={`availability-toggle ${product.available ? "on" : ""}`} onClick={() => void onToggleAvailability(product.id).catch((error) => setFormError(error instanceof Error ? error.message : "No se pudo cambiar la disponibilidad."))} aria-label={product.available ? `Desactivar ${product.name}` : `Activar ${product.name}`} aria-pressed={product.available}><i /></button>}</div>
            <div className="catalog-card-body">
              <span className="catalog-category">{categories.find((item) => item.id === product.categoryId)?.name ?? "Sin categoría"} · {product.fulfillment === "waiter" ? "Mesero" : "Cocina"}</span>
              <h3>{product.name}</h3>
              <p>{product.description || "Agrega una descripción para tus clientes."}</p>
              <div className="catalog-card-footer">
                <strong className={discount?.currentlyActive ? "discount-price" : ""}>{formatMoney(product.price)}{discount?.currentlyActive && <del>{formatMoney(basePrice)}</del>}</strong>
                <span className={product.available ? "availability-label" : "availability-label off"}><i />{product.available ? "Disponible" : "No disponible"}</span>
              </div>
              {discount && <span className={`discount-note ${discount.currentlyActive ? "active" : ""}`}>{discount.currentlyActive ? "Descuento activo" : discount.active ? "Descuento programado" : "Descuento pausado"} · {discount.recurrence === "once" ? "una vez" : discount.recurrence === "daily" ? "diario" : "semanal"}</span>}
              {canManage && <div className="product-card-actions">
                <button className="button button-light button-small" onClick={() => editProduct(product)}><Pencil size={13} /> Editar</button>
                <button className="button button-light button-small" onClick={() => openDiscount(product)}><Tag size={13} /> Promoción</button>
                <button className="icon-button delete-button" onClick={() => { if (window.confirm(`¿Eliminar ${product.name} del menú?`)) void onDeleteProduct(product.id).catch((error) => setFormError(error instanceof Error ? error.message : "No se pudo eliminar el producto.")); }} aria-label={`Eliminar ${product.name}`} title="Eliminar producto"><Trash2 size={14} /></button>
              </div>}
              {discountProductId === product.id && <form className="discount-editor" onSubmit={(event) => void submitDiscount(event)}>
                <strong>Descuento programado</strong>
                <div className="discount-form-grid">
                  <label>Tipo<select value={discountKind} onChange={(event) => setDiscountKind(event.target.value === "amount" ? "amount" : "percent")}><option value="percent">Porcentaje</option><option value="amount">Monto fijo</option></select></label>
                  <label>{discountKind === "percent" ? "Porcentaje (%)" : "Monto (CRC)"}<input type="number" min="0.01" max={discountKind === "percent" ? 100 : undefined} step="0.01" value={discountValue} onChange={(event) => setDiscountValue(event.target.value)} required /></label>
                  <label>Motivo de la oferta<select value={discountReason} onChange={(event) => setDiscountReason(event.target.value)}>{discountReasons.map((reason) => <option value={reason} key={reason}>{reason}</option>)}<option value="__other__">Otro motivo...</option></select></label>
                  {discountReason === "__other__" && <label>Especifica el motivo<input value={customDiscountReason} onChange={(event) => setCustomDiscountReason(event.target.value)} maxLength={80} placeholder="Ej. Celebración de la comunidad" required /></label>}
                  <label>Se repite<select value={discountRecurrence} onChange={(event) => setDiscountRecurrence(event.target.value === "weekly" ? "weekly" : event.target.value === "daily" ? "daily" : "once")}><option value="once">Una vez</option><option value="daily">Todos los días</option><option value="weekly">Cada semana</option></select></label>
                  <label>Fecha inicial<input type="date" value={discountStartsOn} onChange={(event) => setDiscountStartsOn(event.target.value)} required /></label>
                  <label>Fecha final<input type="date" min={discountStartsOn} value={discountEndsOn} onChange={(event) => setDiscountEndsOn(event.target.value)} required /></label>
                  <label>Hora inicial<input type="time" value={discountStartsAt} onChange={(event) => setDiscountStartsAt(event.target.value)} required /></label>
                  <label>Hora final<input type="time" value={discountEndsAt} onChange={(event) => setDiscountEndsAt(event.target.value)} required /></label>
                </div>
                {discountRecurrence === "weekly" && <fieldset className="discount-weekdays"><legend>Días activos</legend>{weekDays.map((day, index) => <label key={day}><input type="checkbox" checked={discountWeekdays.includes(index)} onChange={() => setDiscountWeekdays((current) => current.includes(index) ? current.filter((value) => value !== index) : [...current, index].sort())} />{day}</label>)}</fieldset>}
                <label className="discount-active-toggle"><input type="checkbox" checked={discountActive} onChange={(event) => setDiscountActive(event.target.checked)} /> Activar esta promoción</label>
                {formError && <p className="form-error" role="alert">{formError}</p>}
                <div className="discount-editor-actions">
                  {discount && <button type="button" className="button button-light button-small" onClick={() => { if (window.confirm(`¿Quitar la promoción de ${product.name}?`)) void onDeleteDiscount(product.id).then(() => setDiscountProductId(null)).catch((error) => setFormError(error instanceof Error ? error.message : "No se pudo quitar el descuento.")); }}>Quitar</button>}
                  <button type="button" className="button button-light button-small" onClick={() => { setDiscountProductId(null); setFormError(""); }}>Cancelar</button>
                  <button type="submit" className="button button-dark button-small"><Check size={13} /> Guardar</button>
                </div>
              </form>}
            </div>
          </article>;
        })}</div> : <div className="empty-catalog"><span>⌕</span><strong>No encontramos productos</strong><p>Prueba otra búsqueda o agrega un producto a esta categoría.</p><button className="button button-light" onClick={() => { setSearch(""); setActiveCategory("all"); }}>Ver todos los productos</button></div>}
      </section>
    </div>
  );
}

export default MenuManagement;
