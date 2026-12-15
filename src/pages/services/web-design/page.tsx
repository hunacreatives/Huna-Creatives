import { Link } from 'react-router-dom';
import Navigation from '../../../components/feature/Navigation';
import Footer from '../../home/components/Footer';
import { useSEO } from '../../../hooks/useSEO';
import { services, testimonials, priceNumber } from '../page';
import { webDesignSites } from '../../portfolio/webDesignSites';

// Local landing page for "web design Cebu" searches. Prices come from the
// services list so this page and /services can never disagree.
const web = services.find((s) => s.serviceKey === 'Website Design')!;

const PHONE_DISPLAY = '(+63) 926 751 6692';
const PHONE_HREF = 'tel:+639267516692';
const BOOKING_URL = 'https://calendly.com/hunacreatives/30min';
const QUOTE_HREF = `/contact?service=${encodeURIComponent(web.serviceKey)}`;

// Case study where one exists, otherwise the live site.
const caseStudies: Record<string, string> = {
  'rsvp-studio': '/blog/rsvp-studio-digital-invitation-website-cebu-philippines',
  'hulma-cebu': '/blog/hulma-cebu-architectural-fiberglass-website',
  'fs-architects': '/blog/fs-architects-website-sentro-hub-staff-app',
};
const featuredSites = ['rsvp-studio', 'hulma-cebu', 'fs-architects', 'smartgrid-western']
  .map((id) => webDesignSites.find((s) => s.id === id)!)
  .filter(Boolean);

const included = [
  {
    icon: 'ri-pencil-ruler-2-line',
    title: 'Designed from scratch',
    body: 'No themes or page builders. The layout is drawn for your business, then built in code.',
  },
  {
    icon: 'ri-smartphone-line',
    title: 'Fast on a phone',
    body: 'Most visitors arrive on mobile data. Images are sized for phones and pages open quickly.',
  },
  {
    icon: 'ri-mail-check-line',
    title: 'Inquiries that land',
    body: 'Contact and quote forms send every inquiry straight to your inbox.',
  },
  {
    icon: 'ri-calendar-check-line',
    title: 'Bookings and payments',
    body: 'When the business needs it: class bookings, appointment requests, or GCash, Maya and card payments.',
  },
  {
    icon: 'ri-search-line',
    title: 'Ready for search',
    body: 'Page titles, descriptions, structured data and a sitemap are set up before launch.',
  },
  {
    icon: 'ri-map-pin-line',
    title: 'A studio in Cebu',
    body: 'We meet you at your office or site, and you talk to the people doing the work.',
  },
];

const faqs = [
  {
    q: 'How much does a website cost in Cebu?',
    a: `Custom websites at Huna Creatives start at ${web.startingFromPH} (${web.startingFrom} for clients outside the Philippines). A custom Shopify store starts at ₱70,000. The final price depends on the number of pages and what the site has to do, such as bookings or payments. Send the details and the quote comes back within 24 hours.`,
  },
  {
    q: 'Do you use templates or WordPress themes?',
    a: 'No. Every site is designed from scratch for the business and built in code. If a theme suits your budget better, we will tell you, and our <a href="/blog/shopify-theme-vs-custom-shopify-build-philippines">theme vs custom build guide</a> lays out the trade-off.',
  },
  {
    q: 'Can the website take bookings or payments?',
    a: 'Yes. <a href="/blog/asana-ormoc-pilates-studio-website-booking-hub">Asana Ormoc</a> books trial classes straight into its own admin hub, and <a href="/blog/rsvp-studio-digital-invitation-website-cebu-philippines">The RSVP Studio</a> takes GCash and bank QR payments that it confirms from its own dashboard.',
  },
  {
    q: 'Do you only work with businesses in Cebu?',
    a: 'No. The studio is in Cebu City and works with businesses across Metro Cebu, the rest of the Philippines and abroad. FS Architects practices across Mindanao, SmartGrid Western is in the United States, and Palm Island Barge Co. runs in Australia.',
  },
];

const stripTags = (html: string) => html.replace(/<[^>]+>/g, '');

const glassCardStyle: React.CSSProperties = {
  background: 'rgba(255,255,255,0.45)',
  backdropFilter: 'blur(20px) saturate(160%)',
  WebkitBackdropFilter: 'blur(20px) saturate(160%)',
  border: '1px solid rgba(255,255,255,0.6)',
  boxShadow: '0 8px 32px rgba(36,48,55,0.08), inset 0 1px 0 rgba(255,255,255,0.5)',
};

const primaryBtn =
  'inline-flex items-center justify-center gap-2 w-full sm:w-auto px-7 py-3.5 sm:py-3 rounded-full text-[13px] sm:text-xs font-semibold tracking-widest uppercase text-white whitespace-nowrap transition-transform duration-300 hover:scale-105';
const secondaryBtn =
  'inline-flex items-center justify-center gap-2 w-full sm:w-auto px-7 py-3.5 sm:py-3 rounded-full text-[13px] sm:text-xs font-semibold tracking-widest uppercase text-[#243037]/70 border border-[#243037]/15 hover:text-[#243037] hover:bg-white/40 whitespace-nowrap transition-all';
const orange = { background: 'linear-gradient(135deg, #FF5B05, #FF8A47)', boxShadow: '0 6px 24px rgba(255,91,5,0.35)' };

const webTestimonials = testimonials.filter((t) => t.service === 'Website Design');

const BASE = 'https://www.hunacreatives.com';

export default function WebDesignPage() {
  useSEO({
    title: `Web Design in Cebu — Custom Websites from ${web.startingFromPH}`,
    description: `Custom websites designed and built in Cebu City, from ${web.startingFromPH}. Bookings, payments and inquiry forms built in, no templates. Custom quote in 24 hours.`,
    canonical: '/services/web-design',
    ogImage: '/images/rsvp-studio-home.webp',
    schema: [
      {
        '@context': 'https://schema.org',
        '@type': 'Service',
        '@id': `${BASE}/services/web-design/#service`,
        name: 'Web Design & Development in Cebu',
        serviceType: 'Web design',
        description: web.description,
        provider: { '@id': `${BASE}/#organization` },
        areaServed: [
          { '@type': 'City', name: 'Cebu City' },
          { '@type': 'City', name: 'Mandaue City' },
          { '@type': 'City', name: 'Lapu-Lapu City' },
          { '@type': 'City', name: 'Talisay City' },
          { '@type': 'Country', name: 'Philippines' },
        ],
        offers: [
          { '@type': 'Offer', priceSpecification: { '@type': 'PriceSpecification', minPrice: priceNumber(web.startingFromPH), priceCurrency: 'PHP' } },
          { '@type': 'Offer', priceSpecification: { '@type': 'PriceSpecification', minPrice: priceNumber(web.startingFrom), priceCurrency: 'USD' } },
        ],
      },
      {
        '@context': 'https://schema.org',
        '@type': 'FAQPage',
        mainEntity: faqs.map((f) => ({
          '@type': 'Question',
          name: f.q,
          acceptedAnswer: { '@type': 'Answer', text: stripTags(f.a) },
        })),
      },
      {
        '@context': 'https://schema.org',
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: 'Home', item: BASE },
          { '@type': 'ListItem', position: 2, name: 'Services', item: `${BASE}/services` },
          { '@type': 'ListItem', position: 3, name: 'Web Design', item: `${BASE}/services/web-design` },
        ],
      },
    ],
  });

  return (
    <div className="min-h-screen bg-[#F5F5F5] text-[#243037] font-body">
      <Navigation invertOnScroll />

      <div className="relative overflow-hidden pb-20 sm:pb-0">
        <div
          className="pointer-events-none absolute top-[-10%] -left-[15%] w-[900px] h-[900px] rounded-full"
          style={{ background: 'radial-gradient(circle, rgba(255,91,5,0.14), transparent 72%)', filter: 'blur(70px)', animation: 'orb-float-a 22s ease-in-out infinite' }}
        />
        <div
          className="pointer-events-none absolute top-[10%] -right-[15%] w-[820px] h-[820px] rounded-full"
          style={{ background: 'radial-gradient(circle, rgba(7,80,86,0.36), transparent 72%)', filter: 'blur(70px)', animation: 'orb-float-b 26s ease-in-out infinite' }}
        />
        <div
          className="pointer-events-none absolute top-[55%] -left-[10%] w-[760px] h-[760px] rounded-full"
          style={{ background: 'radial-gradient(circle, rgba(7,80,86,0.3), transparent 72%)', filter: 'blur(70px)', animation: 'orb-float-c 24s ease-in-out infinite' }}
        />

        {/* ═══ HERO ═══ */}
        <section className="relative pt-24 sm:pt-28 pb-12 sm:pb-16">
          <div className="max-w-6xl mx-auto px-4 sm:px-6 text-center sm:text-left">
            <nav aria-label="Breadcrumb" className="text-[12px] sm:text-[11px] text-[#243037]/45 mb-6">
              <Link to="/services" className="hover:text-[#243037]">Services</Link>
              <span className="mx-2">/</span>
              <span>Web Design</span>
            </nav>
            <h1 className="font-display font-bold leading-tight text-[#243037] text-3xl md:text-4xl lg:text-5xl max-w-3xl">
              Web design in Cebu,<br />built from scratch.
            </h1>
            <p className="text-[15px] sm:text-base text-[#243037]/60 leading-relaxed max-w-xl mt-5 mx-auto sm:mx-0">
              Custom websites for businesses in Cebu and across the Philippines, built to take the inquiry, booking or payment on the spot.
            </p>
            <div className="flex flex-col sm:flex-row gap-3 mt-8">
              <a href={BOOKING_URL} target="_blank" rel="noopener noreferrer" className={primaryBtn} style={orange}>
                Book a 30-min call
              </a>
              <Link to={QUOTE_HREF} className={secondaryBtn}>Get a quote</Link>
            </div>
            <div className="flex flex-col items-center sm:flex-row sm:flex-wrap gap-3 sm:gap-6 text-[13px] sm:text-xs text-[#243037]/50 mt-7">
              <span className="flex items-center gap-2"><i className="ri-check-line text-[#FF5B05]" />From {web.startingFromPH}</span>
              <span className="flex items-center gap-2"><i className="ri-check-line text-[#FF5B05]" />Custom quote in 24 hrs</span>
              <span className="flex items-center gap-2"><i className="ri-check-line text-[#FF5B05]" />No templates</span>
            </div>
          </div>
        </section>

        {/* ═══ RECENT SITES ═══ */}
        <section className="relative px-4 sm:px-6 lg:px-8 py-10 sm:py-14">
          <div className="max-w-6xl mx-auto">
            <div className="flex items-end justify-between gap-4 mb-8">
              <h2 className="font-display text-2xl sm:text-3xl font-bold text-[#243037]">Recent websites.</h2>
              <Link to="/portfolio/web-design" className="hidden sm:inline-flex items-center gap-1.5 text-xs font-semibold text-[#075056] hover:text-[#FF5B05] transition-colors">
                All websites <i className="ri-arrow-right-line text-sm" />
              </Link>
            </div>
            <div className="grid sm:grid-cols-2 gap-5">
              {featuredSites.map((site) => {
                const caseStudy = caseStudies[site.id];
                const inner = (
                  <>
                    <div className="relative overflow-hidden" style={{ height: '220px', background: 'rgba(36,48,55,0.05)' }}>
                      <img
                        src={site.image}
                        alt={`${site.name} website`}
                        loading="lazy"
                        className="w-full h-full object-cover object-top transition-transform duration-700 group-hover:scale-105"
                      />
                    </div>
                    <div className="p-6">
                      <p className="text-[11px] sm:text-[10px] font-semibold tracking-[0.2em] uppercase mb-2" style={{ color: site.accentColor }}>
                        {site.displayUrl}
                      </p>
                      <h3 className="font-display text-lg font-bold text-[#243037] mb-2 group-hover:text-[#FF5B05] transition-colors">{site.name}</h3>
                      <p className="text-[13px] text-[#243037]/55 leading-relaxed">{site.description}</p>
                      <span className="inline-flex items-center gap-1.5 mt-4 text-xs font-semibold text-[#075056]">
                        {caseStudy ? 'Read the case study' : 'Visit the site'}
                        <i className={caseStudy ? 'ri-arrow-right-line text-sm' : 'ri-arrow-right-up-line text-sm'} />
                      </span>
                    </div>
                  </>
                );
                return caseStudy ? (
                  <Link key={site.id} to={caseStudy} className="group rounded-2xl overflow-hidden transition-transform duration-500 hover:-translate-y-1" style={glassCardStyle}>
                    {inner}
                  </Link>
                ) : (
                  <a key={site.id} href={site.url} target="_blank" rel="noopener noreferrer" className="group rounded-2xl overflow-hidden transition-transform duration-500 hover:-translate-y-1" style={glassCardStyle}>
                    {inner}
                  </a>
                );
              })}
            </div>
            <Link to="/portfolio/web-design" className="sm:hidden mt-6 inline-flex items-center gap-1.5 text-[13px] font-semibold text-[#075056]">
              All websites <i className="ri-arrow-right-line text-sm" />
            </Link>
          </div>
        </section>

        {/* ═══ WHAT'S INCLUDED ═══ */}
        <section className="relative px-4 sm:px-6 lg:px-8 py-10 sm:py-14">
          <div className="max-w-6xl mx-auto">
            <h2 className="font-display text-2xl sm:text-3xl font-bold text-[#243037] mb-8">In every build.</h2>
            <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-x-8 gap-y-8">
              {included.map((item) => (
                <div key={item.title} className="flex gap-4">
                  <i className={`${item.icon} text-xl text-[#FF5B05] flex-shrink-0 mt-0.5`} />
                  <div>
                    <h3 className="font-display text-base font-bold text-[#243037] mb-1">{item.title}</h3>
                    <p className="text-[14px] sm:text-[13px] text-[#243037]/60 leading-relaxed">{item.body}</p>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* ═══ PRICE + TESTIMONIALS ═══ */}
        <section className="relative px-4 sm:px-6 lg:px-8 py-10 sm:py-14">
          <div className="max-w-6xl mx-auto grid lg:grid-cols-[1fr_1.4fr] gap-6">
            <div className="rounded-3xl p-7 sm:p-9 flex flex-col" style={{ ...glassCardStyle, background: 'rgba(255,255,255,0.72)' }}>
              <p className="text-[11px] font-medium tracking-[0.3em] uppercase text-[#075056] mb-4">Pricing</p>
              <p className="font-display text-4xl font-bold text-[#243037]">From {web.startingFromPH}</p>
              <p className="text-[13px] text-[#243037]/50 mt-1">{web.startingFrom} for clients outside the Philippines</p>
              <p className="text-[14px] sm:text-[13px] text-[#243037]/60 leading-relaxed mt-6 flex-1">
                The final price depends on the number of pages and what the site has to do. Send the details and a custom quote comes back within 24 hours.
              </p>
              <Link to={QUOTE_HREF} className={`${primaryBtn} mt-7`} style={orange}>Get a quote</Link>
            </div>
            <div className="grid sm:grid-cols-2 gap-6">
              {webTestimonials.map((t) => (
                <figure key={t.author} className="rounded-3xl p-7 flex flex-col" style={glassCardStyle}>
                  <i className="ri-double-quotes-l text-2xl text-[#FF5B05]/70 mb-4" />
                  <blockquote className="text-[15px] sm:text-sm text-[#243037]/75 leading-relaxed flex-1">{t.quote}</blockquote>
                  <figcaption className="mt-6">
                    <div className="text-sm font-bold text-[#243037]">{t.author}</div>
                    <div className="text-xs text-[#243037]/45 mt-0.5">{t.role}</div>
                  </figcaption>
                </figure>
              ))}
            </div>
          </div>
        </section>

        {/* ═══ WHERE WE WORK ═══ */}
        <section className="relative px-4 sm:px-6 lg:px-8 py-10 sm:py-14">
          <div className="max-w-3xl mx-auto sm:mx-0 lg:mx-auto">
            <h2 className="font-display text-2xl sm:text-3xl font-bold text-[#243037] mb-4">Based in Cebu City.</h2>
            <p className="text-[15px] sm:text-base text-[#243037]/60 leading-relaxed">
              We build websites for businesses across Metro Cebu, from Cebu City and Mandaue to Lapu-Lapu, Talisay and Consolacion,
              and we come to you: kickoffs, reviews and shoots happen at your office or site.
              Clients elsewhere in the Philippines and abroad work with us remotely, on the same team and the same process.
            </p>
          </div>
        </section>

        {/* ═══ FAQ ═══ */}
        <section className="relative px-4 sm:px-6 lg:px-8 py-10 sm:py-14">
          <div className="max-w-3xl mx-auto">
            <h2 className="font-display text-2xl sm:text-3xl font-bold text-[#243037] mb-6">Questions.</h2>
            <div className="divide-y divide-[#243037]/10 border-y border-[#243037]/10">
              {faqs.map((f) => (
                <details key={f.q} className="group py-5">
                  <summary className="flex items-center justify-between gap-4 cursor-pointer list-none">
                    <h3 className="font-display text-base font-bold text-[#243037]">{f.q}</h3>
                    <i className="ri-add-line text-lg text-[#243037]/40 transition-transform duration-300 group-open:rotate-45" />
                  </summary>
                  <p
                    className="text-[14px] sm:text-[13px] text-[#243037]/65 leading-relaxed mt-3 [&_a]:text-[#075056] [&_a]:underline [&_a]:underline-offset-2"
                    dangerouslySetInnerHTML={{ __html: f.a }}
                  />
                </details>
              ))}
            </div>
          </div>
        </section>

        {/* ═══ CTA ═══ */}
        <section className="relative px-4 sm:px-6 lg:px-8 pt-10 pb-16 sm:pt-14 sm:pb-20">
          <div className="max-w-4xl mx-auto text-center">
            <h2 className="font-display text-2xl sm:text-3xl font-bold text-[#243037] mb-3">Tell us about the site.</h2>
            <p className="text-[15px] sm:text-sm text-[#243037]/55 mb-7">A 30-minute call is enough to scope it. No commitment.</p>
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-center gap-3">
              <a href={BOOKING_URL} target="_blank" rel="noopener noreferrer" className={primaryBtn} style={orange}>Book a 30-min call</a>
              <a href={PHONE_HREF} className={secondaryBtn}>Call {PHONE_DISPLAY}</a>
            </div>
          </div>
        </section>
      </div>

      {/* Mobile: call and booking always one tap away while scrolling. */}
      <div
        className="sm:hidden fixed bottom-0 inset-x-0 z-50 px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] flex gap-3"
        style={{ background: 'rgba(245,245,245,0.85)', backdropFilter: 'blur(16px)', WebkitBackdropFilter: 'blur(16px)', borderTop: '1px solid rgba(36,48,55,0.08)' }}
      >
        <a href={PHONE_HREF} className="flex-1 inline-flex items-center justify-center gap-2 py-3 rounded-full text-[13px] font-semibold text-[#243037] border border-[#243037]/15 bg-white/60">
          <i className="ri-phone-line" /> Call
        </a>
        <a href={BOOKING_URL} target="_blank" rel="noopener noreferrer" className="flex-[1.6] inline-flex items-center justify-center gap-2 py-3 rounded-full text-[13px] font-semibold text-white" style={orange}>
          <i className="ri-calendar-line" /> Book a call
        </a>
      </div>

      <Footer isDark />
    </div>
  );
}
