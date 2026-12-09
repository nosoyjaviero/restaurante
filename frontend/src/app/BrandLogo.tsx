type Props = {
  logoUrl: string;
  businessName: string;
};

function BrandLogo({ logoUrl, businessName }: Props) {
  return logoUrl
    ? <img className="business-logo-image" src={logoUrl} alt={`Logo de ${businessName}`} />
    : <span className="brand-mark" aria-hidden="true"><span /></span>;
}

export default BrandLogo;
