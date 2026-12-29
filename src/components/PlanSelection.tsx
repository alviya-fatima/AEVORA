"use client";

type PlanSelectionProps = {
  onSelect?: (plan: string) => void;
  onManageKeys?: () => void;
};

const plans = [
  {
    id: "01",
    name: "AEVORA FREE",
    tier: "FOUNDATION",
    price: "FREE",
    description: "Begin with the core Aevora intelligence system.",
    features: [
      "Core AI",
      "Basic memory",
      "Essential actions",
      "Command interface",
    ],
    available: true,
  },
  {
    id: "02",
    name: "AEVORA PRO",
    tier: "ADVANCED",
    price: "SOON",
    description: "A deeper intelligence layer with expanded capabilities.",
    features: [
      "Advanced AI",
      "Expanded memory",
      "Advanced actions",
      "Priority intelligence",
    ],
    available: false,
  },
  {
    id: "03",
    name: "AEVORA ULTRA",
    tier: "COMPLETE",
    price: "SOON",
    description: "The complete Aevora intelligence architecture.",
    features: [
      "Maximum intelligence",
      "Extended memory",
      "Full action system",
      "Complete Aevora layer",
    ],
    available: false,
  },
];

export default function PlanSelection({ onSelect, onManageKeys }: PlanSelectionProps) {
  return (
    <main className="relative min-h-screen overflow-hidden bg-[#030816] text-[#e6eeff]">
      {/* BACKGROUND */}
      <div className="pointer-events-none absolute inset-0 overflow-hidden">

        {/* CENTRAL CORE */}
        <div className="absolute left-1/2 top-1/2 h-[520px] w-[520px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-[#3B82F6]/[0.16] blur-[150px]" />

        <div className="absolute left-1/2 top-1/2 h-[260px] w-[260px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-[#60A5FA]/[0.10] blur-[90px]" />

        {/* CORE RINGS */}
        <div className="absolute left-1/2 top-1/2 h-[360px] w-[360px] -translate-x-1/2 -translate-y-1/2 rounded-full border border-[#60A5FA]/[0.18]" />

        <div className="absolute left-1/2 top-1/2 h-[620px] w-[620px] -translate-x-1/2 -translate-y-1/2 rounded-full border border-[#60A5FA]/[0.10]" />

        <div className="absolute left-1/2 top-1/2 h-[900px] w-[900px] -translate-x-1/2 -translate-y-1/2 rounded-full border border-[#60A5FA]/[0.06]" />

        {/* GRID */}
        <div
          className="absolute inset-0 opacity-[0.16]"
          style={{
            backgroundImage:
              "linear-gradient(rgba(96,165,250,0.10) 1px, transparent 1px), linear-gradient(90deg, rgba(96,165,250,0.10) 1px, transparent 1px)",
            backgroundSize: "80px 80px",
          }}
        />

        {/* SYSTEM LINES */}
        <div className="absolute left-0 right-0 top-[15%] h-px bg-[#60A5FA]/[0.14]" />
        <div className="absolute left-0 right-0 bottom-[15%] h-px bg-[#60A5FA]/[0.14]" />

        <div className="absolute bottom-0 left-[18%] top-0 w-px bg-[#60A5FA]/[0.08]" />
        <div className="absolute bottom-0 right-[18%] top-0 w-px bg-[#60A5FA]/[0.08]" />

        {/* CORNER MARKERS */}
        <div className="absolute left-8 top-8 h-16 w-16 border-l border-t border-[#60A5FA]/30" />
        <div className="absolute right-8 top-8 h-16 w-16 border-r border-t border-[#60A5FA]/30" />
        <div className="absolute bottom-8 left-8 h-16 w-16 border-b border-l border-[#60A5FA]/30" />
        <div className="absolute bottom-8 right-8 h-16 w-16 border-b border-r border-[#60A5FA]/30" />

        {/* VIGNETTE */}
        <div
          className="absolute inset-0"
          style={{
            background:
              "radial-gradient(circle at center, transparent 15%, rgba(2,6,23,0.72) 78%, rgba(2,6,23,0.98) 100%)",
          }}
        />
      </div>

      {/* CONTENT */}
      <div className="relative z-10 mx-auto flex min-h-screen w-full max-w-7xl flex-col px-7 py-8">

        {/* TOP BAR */}
        <header className="flex items-center justify-between border-b border-[#60A5FA]/15 pb-5">
          <div className="flex items-center gap-4">
            <div className="flex items-center gap-2">
              <span className="h-2 w-2 rounded-full bg-[#60A5FA] shadow-[0_0_12px_#60A5FA]" />
              <span className="text-[8px] tracking-[0.4em] text-[#e6eeff]/75">
                AEVORA
              </span>
            </div>

            <span className="h-3 w-px bg-[#60A5FA]/25" />

            <span className="text-[7px] tracking-[0.3em] text-[#93a4c8]/55">
              INTELLIGENCE ARCHITECTURE
            </span>
          </div>

          <div className="flex items-center gap-3">
            {onManageKeys && (
              <button
                type="button"
                onClick={onManageKeys}
                className="rounded-full border border-[#60A5FA]/35 bg-[#60A5FA]/[0.08] px-3.5 py-1.5 text-[7px] tracking-[0.22em] text-[#dbeafe] transition-all duration-300 hover:border-[#60A5FA]/70 hover:bg-[#60A5FA]/[0.16] hover:text-white"
              >
                API KEYS
              </button>
            )}

            <span className="text-[7px] tracking-[0.25em] text-[#93a4c8]/50">
              SYSTEM
            </span>

            <span className="flex items-center gap-2 rounded-full border border-[#60A5FA]/25 bg-[#60A5FA]/[0.08] px-3 py-1.5 text-[7px] tracking-[0.2em] text-[#60A5FA]">
              <span className="h-1 w-1 rounded-full bg-[#60A5FA] shadow-[0_0_8px_#60A5FA]" />
              ONLINE
            </span>
          </div>
        </header>

        {/* HERO */}
        <section className="relative flex flex-1 flex-col justify-center py-10">

          <div className="mb-12 max-w-3xl">
            <div className="mb-6 flex items-center gap-3">
              <span className="h-px w-12 bg-[#60A5FA]/50" />
              <span className="text-[7px] tracking-[0.4em] text-[#60A5FA]/80">
                IDENTITY VERIFIED
              </span>
            </div>

            <h1 className="text-4xl font-extralight tracking-[0.12em] text-[#e6eeff] sm:text-5xl">
              CHOOSE YOUR
              <br />
              <span className="text-[#93a4c8]/80">INTELLIGENCE.</span>
            </h1>

            <p className="mt-6 max-w-lg text-[9px] leading-6 tracking-[0.08em] text-[#93a4c8]/70">
              Select the Aevora intelligence architecture you want to activate.
              Your system begins with the foundation and expands as Aevora evolves.
            </p>
          </div>

          {/* PLAN ARCHITECTURE */}
          <section className="grid gap-4 lg:grid-cols-3">

            {plans.map((plan) => (
              <button
                key={plan.id}
                type="button"
                disabled={!plan.available}
                onClick={() => plan.available && onSelect?.(plan.name)}
                className={`group relative min-h-[420px] overflow-hidden rounded-[22px] border text-left backdrop-blur-sm transition-all duration-500 ${
                  plan.available
                    ? "border-[#60A5FA]/35 bg-[#60A5FA]/[0.07] shadow-[0_20px_60px_rgba(37,99,235,0.14)] hover:-translate-y-1 hover:border-[#60A5FA]/70 hover:bg-[#60A5FA]/[0.12]"
                    : "cursor-not-allowed border-[#60A5FA]/10 bg-[#071226]/55"
                }`}
              >

                {/* CARD TOP LINE */}
                <div
                  className={`absolute left-0 right-0 top-0 h-px ${
                    plan.available
                      ? "bg-[#60A5FA]/70"
                      : "bg-[#60A5FA]/15"
                  }`}
                />

                {/* CARD CORE */}
                <div className="absolute -right-24 -top-24 h-52 w-52 rounded-full bg-[#60A5FA]/[0.10] blur-[70px]" />

                <div className="relative flex h-full flex-col p-7">

                  {/* NUMBER + STATUS */}
                  <div className="flex items-center justify-between">
                    <span className="text-[8px] tracking-[0.35em] text-[#93a4c8]/50">
                      {plan.id}
                    </span>

                    <span
                      className={`text-[6px] tracking-[0.25em] ${
                        plan.available
                          ? "text-[#60A5FA]"
                          : "text-[#93a4c8]/40"
                      }`}
                    >
                      {plan.available ? "AVAILABLE" : "LOCKED"}
                    </span>
                  </div>

                  {/* PLAN IDENTITY */}
                  <div className="mt-14">
                    <span className="text-[7px] tracking-[0.35em] text-[#93a4c8]/50">
                      {plan.tier}
                    </span>

                    <h2 className="mt-3 text-xl font-light tracking-[0.1em] text-[#e6eeff]">
                      {plan.name}
                    </h2>

                    <p className="mt-4 max-w-xs text-[8px] leading-5 tracking-[0.05em] text-[#93a4c8]/70">
                      {plan.description}
                    </p>
                  </div>

                  {/* DIVIDER */}
                  <div className="my-8 h-px bg-[#60A5FA]/15" />

                  {/* FEATURES */}
                  <div className="space-y-4">
                    {plan.features.map((feature) => (
                      <div key={feature} className="flex items-center gap-3">
                        <span
                          className={`h-1 w-1 rounded-full ${
                            plan.available
                              ? "bg-[#60A5FA] shadow-[0_0_8px_#60A5FA]"
                              : "bg-[#60A5FA]/20"
                          }`}
                        />

                        <span
                          className={`text-[8px] tracking-[0.06em] ${
                            plan.available ? "text-[#dbeafe]/75" : "text-[#93a4c8]/45"
                          }`}
                        >
                          {feature}
                        </span>
                      </div>
                    ))}
                  </div>

                  {/* BOTTOM */}
                  <div className="mt-auto flex items-end justify-between pt-10">

                    <div>
                      <span className="block text-[6px] tracking-[0.3em] text-[#93a4c8]/50">
                        ACCESS
                      </span>

                      <span className="mt-2 block text-[11px] tracking-[0.2em] text-[#dbeafe]/85">
                        {plan.price}
                      </span>
                    </div>

                    <div
                      className={`flex h-10 w-10 items-center justify-center rounded-full border text-sm transition-all ${
                        plan.available
                          ? "border-[#60A5FA]/35 text-[#60A5FA] group-hover:border-[#60A5FA]/70 group-hover:bg-[#60A5FA]/15 group-hover:text-white"
                          : "border-[#60A5FA]/10 text-[#93a4c8]/30"
                      }`}
                    >
                      →
                    </div>

                  </div>
                </div>
              </button>
            ))}

          </section>

          {/* LOWER SYSTEM INFORMATION */}
          <div className="mt-8 flex flex-wrap items-center justify-between gap-5 border-t border-[#60A5FA]/15 pt-5">

            <div className="flex items-center gap-5 text-[6px] tracking-[0.3em] text-[#93a4c8]/50">
              <span>VOICE</span>
              <span>MEMORY</span>
              <span>ACTION</span>
              <span>INTELLIGENCE</span>
            </div>

            <span className="text-[6px] tracking-[0.3em] text-[#93a4c8]/35">
              AEVORA // PERSONAL INTELLIGENCE SYSTEM
            </span>

          </div>
        </section>
      </div>
    </main>
  );
}
