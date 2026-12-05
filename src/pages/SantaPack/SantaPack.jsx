import { useCallback, useState } from "react";
import { Link } from "react-router-dom";
import PublicHeader from "../../components/layout/PublicHeader";
import { useAuth } from "../../context/AuthContext";

/* Santa Letter + Good List Certificate pack — standalone ₹199
   product page. The same pack is a free bonus with an Abacus
   Buddy Christmas purchase (downloaded from the Abacus account).
   Prices and entitlement are decided on the server; this page
   only starts checkout and downloads after the server confirms. */
const PRICE_INR = 199;

const contents = [
  { icon: "🎅", title: "Letter from Santa", text: "A warm Christmas letter for your child — in English and in Tamil." },
  { icon: "⭐", title: "Good List Certificate", text: "A certificate to celebrate your child's good deeds this year — English and Tamil." },
  { icon: "✉️", title: "Write to Santa", text: "A page for your child to write their own letter to Santa." },
];

const loadRazorpay = () => new Promise((resolve, reject) => {
  if (window.Razorpay) return resolve();
  const script = document.createElement("script");
  script.src = "https://checkout.razorpay.com/v1/checkout.js";
  script.onload = resolve;
  script.onerror = () => reject(new Error("Payment window did not load. Check your connection and try again."));
  document.head.appendChild(script);
});

export default function SantaPack() {
  const { user, userProfile, loading, loginWithGoogle } = useAuth();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const owned = userProfile?.santaPack === true;

  const api = useCallback(async (path, options = {}) => {
    const token = await user.getIdToken();
    const response = await fetch(path, {
      ...options,
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...(options.headers || {}) },
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(data.message || "Something went wrong. Please try again.");
      error.code = data.code || "";
      throw error;
    }
    return data;
  }, [user]);

  const download = useCallback(async () => {
    setBusy(true);
    setMessage("Getting your Santa pack…");
    try {
      const token = await user.getIdToken();
      const response = await fetch("/api/santa-download", { headers: { Authorization: `Bearer ${token}` } });
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw new Error(data.message || "Download failed. Please try again.");
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = "santa-pack-2026.pdf";
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      setMessage("Download started — check your downloads folder. Merry Christmas! 🎄");
    } catch (error) {
      setMessage(error.message || "Download failed. Please try again.");
    } finally {
      setBusy(false);
    }
  }, [user]);

  const verify = useCallback(async (resp, attempt = 1) => {
    try {
      await api("/api/santa-verify", {
        method: "POST",
        body: JSON.stringify({
          razorpay_order_id: resp.razorpay_order_id,
          razorpay_payment_id: resp.razorpay_payment_id,
          razorpay_signature: resp.razorpay_signature,
        }),
      });
      setMessage("Payment done — the Santa pack is yours. Download it below. 🎄");
    } catch (error) {
      if (error.code === "payment_not_captured" && attempt < 5) {
        setMessage("Payment done — waiting for it to settle…");
        setTimeout(() => verify(resp, attempt + 1), 2000);
        return;
      }
      setMessage(`Payment went through but we could not unlock it yet. ${error.message || "Try refreshing the page."}`);
    } finally {
      setBusy(false);
    }
  }, [api]);

  const buy = useCallback(async () => {
    if (!user) return;
    setBusy(true);
    setMessage("Starting payment…");
    try {
      await loadRazorpay();
      const order = await api("/api/santa-order", { method: "POST", body: JSON.stringify({}) });
      const checkout = new window.Razorpay({
        key: order.keyId,
        amount: order.amount,
        currency: order.currency,
        name: "PromptStudio — Santa Pack",
        description: "Santa Letter + Good List Certificate pack (English + Tamil)",
        order_id: order.orderId,
        prefill: { name: user.displayName || "", email: user.email || "" },
        theme: { color: "#b91c1c" },
        method: { upi: true, card: true, netbanking: true, wallet: true, emi: false },
        modal: { ondismiss: () => { setBusy(false); setMessage("Payment not done. No money was taken. Try again when ready."); } },
        handler: (resp) => { setMessage("Checking your payment…"); verify(resp); },
      });
      checkout.on("payment.failed", (resp) => {
        setBusy(false);
        setMessage(`Payment failed — no money was taken. ${resp?.error?.description || "Try again."}`);
      });
      checkout.open();
    } catch (error) {
      setBusy(false);
      setMessage(error.message || "Could not start payment. Try again.");
    }
  }, [api, user, verify]);

  return (
    <main className="min-h-screen bg-slate-950 text-white">
      <PublicHeader />
      <section className="mx-auto max-w-6xl px-5 py-12 sm:px-6 sm:py-16">
        <div className="mx-auto max-w-3xl text-center">
          <p className="text-xs font-black uppercase tracking-[0.24em] text-red-300">Christmas special 🎄</p>
          <h1 className="mt-3 text-4xl font-black tracking-tight sm:text-5xl">Santa Letter + Good List Certificate pack</h1>
          <p className="mt-4 text-sm leading-7 text-slate-300 sm:text-base">Santa Letter + Good List Certificate pack (English + Tamil). Print at home. ₹199 one-time.</p>
          <p className="mt-2 text-sm leading-6 text-slate-400">Want your child's name printed? Message us after buying.</p>
          <p className="mt-4 text-3xl font-black text-white">₹{PRICE_INR} <span className="text-sm font-bold text-slate-400">one-time · PDF download</span></p>

          <div className="mt-6 flex flex-wrap justify-center gap-3">
            {loading ? (
              <span className="rounded-xl border border-slate-700 px-5 py-3 text-sm font-bold text-slate-300">Loading…</span>
            ) : owned ? (
              <button type="button" onClick={download} disabled={busy} className="rounded-xl bg-red-700 px-5 py-3 text-sm font-bold hover:bg-red-600 disabled:opacity-60">Download your Santa pack (PDF)</button>
            ) : user ? (
              <button type="button" onClick={buy} disabled={busy} className="rounded-xl bg-red-700 px-5 py-3 text-sm font-bold hover:bg-red-600 disabled:opacity-60">Buy the Santa pack — ₹{PRICE_INR}</button>
            ) : (
              <>
                <button type="button" onClick={() => loginWithGoogle().catch(() => setMessage("Sign-in did not complete. Try again."))} className="rounded-xl bg-red-700 px-5 py-3 text-sm font-bold hover:bg-red-600">Sign in to buy — ₹{PRICE_INR}</button>
                <Link to="/login" className="rounded-xl border border-slate-700 px-5 py-3 text-sm font-bold text-slate-200 hover:bg-slate-900">Log in with email</Link>
              </>
            )}
          </div>
          {message ? <p className="mx-auto mt-4 max-w-xl text-sm leading-6 text-slate-300" role="status">{message}</p> : null}
          {!user && !loading ? <p className="mt-3 text-xs leading-5 text-slate-500">Sign in first so the pack stays saved to your account — you can download it again any time.</p> : null}
        </div>

        <div className="mt-10 grid gap-4 md:grid-cols-3">
          {contents.map((item) => (
            <article key={item.title} className="rounded-2xl border border-slate-800 bg-slate-900 p-5">
              <div className="text-2xl">{item.icon}</div>
              <h2 className="mt-3 text-lg font-black">{item.title}</h2>
              <p className="mt-2 text-sm leading-6 text-slate-400">{item.text}</p>
            </article>
          ))}
        </div>

        <section className="mx-auto mt-8 max-w-4xl rounded-2xl border border-red-500/20 bg-red-500/10 p-6 text-center">
          <h2 className="text-lg font-black">Free with Abacus Buddy 🎅</h2>
          <p className="mt-2 text-sm leading-6 text-slate-300">Buying Abacus Buddy this Christmas (₹249 till Dec 25)? This Santa pack is free with your purchase — after buying, download it from your Abacus account. No need to buy it twice.</p>
          <p className="mt-3 text-sm leading-6 text-slate-400">5 printable pages · English + Tamil · print at home · write your child's name on the letter and certificate.</p>
        </section>

        <div className="mt-8 flex flex-wrap justify-center gap-4 text-sm text-slate-500">
          <Link to="/" className="hover:text-white">⌂ Home</Link>
          <Link to="/help" className="hover:text-white">Help</Link>
          <Link to="/contact" className="hover:text-white">Contact</Link>
          <Link to="/refund" className="hover:text-white">Refund Policy</Link>
        </div>
      </section>
    </main>
  );
}
