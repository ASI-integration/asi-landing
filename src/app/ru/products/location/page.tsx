import { StrProductLanding, strProductMetadata } from '@/components/ru/StrProductShowcase';
import { STR_PRODUCTS } from '@/config/strProductShowcase';

const product = STR_PRODUCTS[0];
export const metadata = strProductMetadata(product);

export default function ProductPage() {
  return <StrProductLanding product={product} />;
}
