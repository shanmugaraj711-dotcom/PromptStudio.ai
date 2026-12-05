import { Link } from "react-router-dom";
import PublicHeader from "../../components/layout/PublicHeader";

// International service lane landing page (/build).
// Prices are PROPOSED starter prices — owner approves before merge (deploy lock).
// Booking CTA: replace BOOKING_URL with the owner's Cal.com link when created.
const BOOKING_URL = ""; // TODO(owner): paste Cal.com booking URL here
const CONTACT_EMAIL = "support@promptstudioai.in";
// Checklist PDF ships in public/ as a direct download; email fallback stays on the page.
const CHECKLIST_URL = "/mvp-launch-checklist.pdf";

const proof = [
  { name: "Abacus Buddy", note: "Live learning app with paying customers — product, payments, support", href: "https://abacus.promptstudioai.in" },
  { name: "DevOps Kit", note: "Live storefront with real checkout and protected downloads", href: "https://promptstudioai.in/" },
  { name: "PromptStudio.ai", note: "AI product with accounts, credits, API, and admin tooling", href: "https://promptstudioai.in" },
  { name: "PraiseWall", note: "Freemium social-proof product, live", href: "https://promptstudioai.in/praisewall/" },
  { name: "Kaasu", note: "PayPal invoicing app — the same rails you'll pay us on", href: "https://kaasu-7asj.vercel.app" },
];

const packages = [
  {
    name: "Launch Site",
    price: "$499",
    timeline: "5–7 days",
    tagline: "A fast, credible web presence that turns visitors into enquiries.",
    features: [
      "Up to 5 pages, mobile-first design",
      "Contact form + email notifications",
      "Basic SEO setup (titles, meta, sitemap)",
      "Analytics wired in",
      "Deployed on your domain with HTTPS",
      "2 revision rounds included",
    ],
  },
  {
    name: "MVP Build",
    price: "$1,499",
    timeline: "2–3 weeks",
    tagline: "A working product your first users can actually use — not a mockup.",
    features: [
      "One core user journey, end to end",
      "Accounts, database, admin view",
      "Payments wired in if your MVP sells",
      "Deployed live + handover walkthrough",
      "2 weeks of bug-fix support",
      "Mid-build demo + pre-launch feedback rounds",
    ],
    featured: true,
  },
  {
    name: "AI App",
    price: "$2,499",
    timeline: "3–4 weeks",
    tagline: "An MVP with a real AI feature at its core — chat, generation, analysis.",
    features: [
      "Everything in MVP Build",
      "One AI feature integrated end to end",
      "Usage caps + cost controls built in",
      "Prompt tuning on your real sample inputs",
      "2 weeks of bug-fix support",
      "Mid-build demo + pre-launch feedback rounds",
    ],
  },
];

const steps = [
  { title: "1. Free scoping call", text: "30 minutes. We map the smallest launchable version of your idea and a fixed price. No obligation." },
  { title: "2. Proposal + advance", text: "Same-day written scope and timeline. 50% advance via PayPal invoice starts the build." },
  { title: "3. Build with demos", text: "You get a live demo link mid-build and a feedback round before launch. No black-box surprises." },
  { title: "4. Launch + handover", text: "Deployed on your domain, code and accounts in your name. Final 50% on delivery." },
];

const faqs = [
  {
    q: "Where are you based? Will time zones be a problem?",
    a: "Chennai, India (IST). Calls run in IST evenings, which overlap EU mornings/afternoons and US mornings. Day-to-day work is async with demo links, so progress never waits on a meeting.",
  },
  {
    q: "How do I pay?",
    a: "PayPal invoice — 50% to start, 50% on delivery. Invoices are sent through Kaasu, our own invoicing app. Work starts when the advance lands.",
  },
  {
    q: "What counts as a revision?",
    a: "Design/content tweaks within the agreed scope. Each package includes the revision rounds listed above; extra rounds are quoted before they're done — never billed silently.",
  },
  {
    q: "Who owns the code?",
    a: "You do — code, domain, and accounts are in your name from day one. We only ask to show the work in our portfolio unless you'd rather we didn't.",
  },
  {
    q: "Do you guarantee sales or rankings?",
    a: "No — and be careful with anyone who does. We guarantee the build: fixed scope, working product, launched on your domain. Markets decide the rest.",
  },
  {
    q: "What if my idea is bigger than these packages?",
    a: "Book the free call. We'll scope the smallest launchable version first (that's usually the smart move anyway) and quote any follow-up phases separately.",
  },
];

function CtaButtons() {
  return (
    <div className="flex flex-wrap justify-center gap-3">
      {BOOKING_URL ? (
        <a href={BOOKING_URL} target="_blank" rel="noreferrer" className="rounded-xl bg-brand-400 px-5 py-3 text-sm font-black text-slate-950 hover:bg-brand-300">
          Book a free scoping call
        </a>
      ) : (
        <a href={`mailto:${CONTACT_EMAIL}?subject=${encodeURIComponent("Build enquiry — scoping call")}`} className="rounded-xl bg-brand-400 px-5 py-3 text-sm font-black text-slate-950 hover:bg-brand-300">
          Book a free scoping call
        </a>
      )}
      <a href={CHECKLIST_URL} download className="rounded-xl border border-slate-700 px-5 py-3 text-sm font-bold text-slate-200 hover:bg-slate-900">
        Get the free 7-Day MVP Checklist
      </a>
    </div>
  );
}

export default function Build() {
  return (
    <main className="min-h-screen bg-slate-950 text-white">
      <PublicHeader />
      <section className="mx-auto max-w-6xl px-5 py-12 sm:px-6 sm:py-16">
        <div className="mx-auto max-w-3xl text-center">
          <p className="text-xs font-black uppercase tracking-[0.24em] text-brand-300">Build with PromptStudio</p>
          <h1 className="mt-3 text-4xl font-black tracking-tight sm:text-5xl">Your idea, launched. Fixed price, real product.</h1>
          <p className="mt-4 text-sm leading-7 text-slate-300 sm:text-base">
            Websites, MVPs, and AI apps for founders — built by a solo maker who ships his own products,
            priced for a first launch, not an agency retainer.
          </p>
          <div className="mt-6">
            <CtaButtons />
          </div>
          <p className="mt-3 text-xs text-slate-400">Free 30-min call · fixed scope · 50% to start, 50% on delivery</p>
          <a href="#packages" className="mt-3 inline-block text-sm font-bold text-brand-300 hover:underline">See packages ↓</a>
        </div>

        <div className="mx-auto mt-12 max-w-4xl">
          <h2 className="text-center text-sm font-black uppercase tracking-[0.2em] text-slate-400">Proof, not promises — shipped and live</h2>
          <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {proof.map((item) => (
              <a
                key={item.name}
                href={item.href}
                target="_blank"
                rel="noreferrer"
                className="block rounded-2xl border border-slate-800 bg-slate-900 p-4 transition hover:border-brand-400/50 hover:bg-slate-900/70"
              >
                <h3 className="text-base font-black text-brand-300">{item.name} <span aria-hidden="true" className="text-xs">↗</span></h3>
                <p className="mt-1 text-sm leading-6 text-slate-400">{item.note}</p>
              </a>
            ))}
            <article className="rounded-2xl border border-brand-500/30 bg-brand-500/10 p-4">
              <h3 className="text-base font-black">5 products live</h3>
              <p className="mt-1 text-sm leading-6 text-slate-300">Real checkouts, real users, real support — the same build quality your project gets.</p>
            </article>
          </div>
        </div>

        <div id="packages" className="mt-14 grid scroll-mt-24 gap-4 lg:grid-cols-3">
          {packages.map((pkg) => (
            <article
              key={pkg.name}
              className={`rounded-2xl border p-6 ${pkg.featured ? "border-brand-400/60 bg-brand-500/10" : "border-slate-800 bg-slate-900"}`}
            >
              <div className="flex items-baseline justify-between gap-2">
                <h2 className="text-xl font-black">{pkg.name}</h2>
                <span className="text-xs font-bold uppercase tracking-wide text-slate-400">{pkg.timeline}</span>
              </div>
              <p className="mt-3 text-4xl font-black text-brand-300">{pkg.price}</p>
              <p className="mt-2 text-sm leading-6 text-slate-300">{pkg.tagline}</p>
              <ul className="mt-4 space-y-2 text-sm leading-6 text-slate-300">
                {pkg.features.map((feature) => (
                  <li key={feature} className="flex gap-2">
                    <span aria-hidden="true" className="text-brand-400">✓</span>
                    <span>{feature}</span>
                  </li>
                ))}
              </ul>
              <a
                href={`mailto:${CONTACT_EMAIL}?subject=${encodeURIComponent(`Build enquiry — ${pkg.name}`)}`}
                className={`mt-6 block rounded-xl px-5 py-3 text-center text-sm font-black ${pkg.featured ? "bg-brand-400 text-slate-950 hover:bg-brand-300" : "border border-slate-700 font-bold text-slate-200 hover:bg-slate-800"}`}
              >
                Start with {pkg.name}
              </a>
            </article>
          ))}
        </div>
        <p className="mt-4 text-center text-xs text-slate-400">
          Starter pricing for our first service clients. Scope is fixed per package — anything extra is quoted before it's built.
        </p>

        <div className="mx-auto mt-14 max-w-4xl">
          <h2 className="text-center text-2xl font-black">How it works</h2>
          <div className="mt-5 grid gap-4 sm:grid-cols-2">
            {steps.map((step) => (
              <article key={step.title} className="rounded-2xl border border-slate-800 bg-slate-900 p-5">
                <h3 className="text-base font-black text-brand-300">{step.title}</h3>
                <p className="mt-2 text-sm leading-6 text-slate-400">{step.text}</p>
              </article>
            ))}
          </div>
        </div>

        <div className="mx-auto mt-14 max-w-3xl">
          <h2 className="text-center text-2xl font-black">Questions, answered straight</h2>
          <div className="mt-5 space-y-3">
            {faqs.map((faq) => (
              <details key={faq.q} className="rounded-2xl border border-slate-800 bg-slate-900 p-5">
                <summary className="cursor-pointer text-base font-bold">{faq.q}</summary>
                <p className="mt-2 text-sm leading-6 text-slate-400">{faq.a}</p>
              </details>
            ))}
          </div>
        </div>

        <div className="mx-auto mt-14 max-w-3xl rounded-2xl border border-brand-500/30 bg-brand-500/10 p-6 text-center">
          <h2 className="text-2xl font-black">Start with the free checklist</h2>
          <p className="mt-2 text-sm leading-6 text-slate-300">
            Not ready to talk yet? Take the 7-Day MVP Launch Checklist — the scoping process behind every build above.
          </p>
          <div className="mt-5">
            <CtaButtons />
          </div>
          <p className="mt-4 text-xs text-slate-500">
            Prefer email? <a className="text-brand-300 hover:underline" href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>
          </p>
        </div>

        <div className="mt-8 flex flex-wrap justify-center gap-4 text-sm text-slate-500">
          <Link to="/" className="hover:text-white">⌂ Home</Link>
          <Link to="/about" className="hover:text-white">About</Link>
          <Link to="/contact" className="hover:text-white">Contact</Link>
          <Link to="/terms" className="hover:text-white">Terms</Link>
        </div>
      </section>
    </main>
  );
}
