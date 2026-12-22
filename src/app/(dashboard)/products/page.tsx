import { getCurrentDictionary } from "@/server/i18n";
import { ProductCatalog } from "@/components/products/product-catalog";
import { requireSession } from "@/server/auth/session";
export async function generateMetadata() {
  const dictionary = await getCurrentDictionary();
  return { title: dictionary.navigation.productCatalog };
}

export default async function ProductsPage() {
  const session = await requireSession();
  return <ProductCatalog canManage={session.role === "ADMIN" || session.role === "PURCHASING"} />;
}
