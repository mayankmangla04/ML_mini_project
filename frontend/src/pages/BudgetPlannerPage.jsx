import React from "react";
import { Fuel, Hotel, Percent, Receipt, Utensils, Wallet } from "lucide-react";
import { usePlatform } from "../context/PlatformContext";
import BudgetCharts from "../components/BudgetCharts";
import MetricCard from "../components/MetricCard";
import StatusBadge from "../components/StatusBadge";
import { calculateEstimatedFuelCost, formatCurrency, formatDistanceKm } from "../utils/formatters";

export default function BudgetPlannerPage() {
  const { journeyForm, setJourneyForm, budgetInputs, setBudgetInputs, routeState } = usePlatform();

  const calculatedFuel = calculateEstimatedFuelCost(
    routeState.data?.distance_km,
    journeyForm.mileage,
    journeyForm.fuelPrice
  );

  const safeNonNegative = (val) => {
    const num = Number(val);
    return Number.isFinite(num) && num >= 0 ? num : 0;
  };

  const fuelEst = calculatedFuel || 0;
  const foodEst = safeNonNegative(budgetInputs.foodEstimated);
  const hotelEst = safeNonNegative(budgetInputs.hotelEstimated);
  const miscEst = safeNonNegative(budgetInputs.miscEstimated);
  const totalEstimated = fuelEst + foodEst + hotelEst + miscEst;

  const parseOptionalActual = (val) => {
    if (val === "" || val === null || val === undefined) return null;
    const num = Number(val);
    return Number.isFinite(num) && num >= 0 ? num : null;
  };

  const fuelAct = parseOptionalActual(budgetInputs.fuelActual);
  const foodAct = parseOptionalActual(budgetInputs.foodActual);
  const hotelAct = parseOptionalActual(budgetInputs.hotelActual);
  const miscAct = parseOptionalActual(budgetInputs.miscActual);

  const hasAnyActual = [fuelAct, foodAct, hotelAct, miscAct].some((v) => v !== null);
  const totalActual = (fuelAct || 0) + (foodAct || 0) + (hotelAct || 0) + (miscAct || 0);

  const totalBudget = safeNonNegative(journeyForm.totalBudget);
  const activeSpend = hasAnyActual ? totalActual : totalEstimated;
  const remainingBudget = totalBudget - activeSpend;
  const utilizationPct = totalBudget > 0 ? (activeSpend / totalBudget) * 100 : null;

  const categories = [
    {
      key: "fuel",
      label: "Fuel Cost",
      icon: Fuel,
      estimated: calculatedFuel,
      estimatedNote: calculatedFuel != null
        ? `Calculated: (${formatDistanceKm(routeState.data?.distance_km)} ÷ ${journeyForm.mileage} km/unit) × ₹${journeyForm.fuelPrice}`
        : "Plan a valid route (with mileage > 0) to calculate fuel cost automatically",
      isCalculated: true,
      actualKey: "fuelActual",
      actualVal: budgetInputs.fuelActual,
      actualValue: fuelAct,
    },
    {
      key: "food",
      label: "Food Expenses",
      icon: Utensils,
      estimated: foodEst,
      estimatedKey: "foodEstimated",
      estimatedNote: "User-entered meal estimate (₹)",
      isCalculated: false,
      actualKey: "foodActual",
      actualVal: budgetInputs.foodActual,
      actualValue: foodAct,
    },
    {
      key: "hotel",
      label: "Hotel Expenses",
      icon: Hotel,
      estimated: hotelEst,
      estimatedKey: "hotelEstimated",
      estimatedNote: "User-entered lodging estimate (₹)",
      isCalculated: false,
      actualKey: "hotelActual",
      actualVal: budgetInputs.hotelActual,
      actualValue: hotelAct,
    },
    {
      key: "misc",
      label: "Miscellaneous Expenses",
      icon: Receipt,
      estimated: miscEst,
      estimatedKey: "miscEstimated",
      estimatedNote: "User-entered tolls, parking, and contingency (₹)",
      isCalculated: false,
      actualKey: "miscActual",
      actualVal: budgetInputs.miscActual,
      actualValue: miscAct,
    },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-slate-100 sm:text-2xl">
            Budget Planner
          </h1>
          <p className="mt-1 text-sm text-slate-400">
            Track calculated fuel cost alongside user-entered food, hotel, miscellaneous, and actual expenses.
          </p>
        </div>
        <StatusBadge label="CALCULATED VS USER ACTUALS" tone="amber" />
      </div>

      {/* Top Budget Metrics */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-5">
        <MetricCard
          label="Total Budget"
          value={formatCurrency(totalBudget)}
          subtext="Trip budget cap"
          icon={Wallet}
          badgeLabel="CAP"
          badgeTone="slate"
        />
        <MetricCard
          label="Fuel Estimate"
          value={calculatedFuel != null ? formatCurrency(calculatedFuel) : "N/A"}
          subtext={
            routeState.data
              ? `${formatDistanceKm(routeState.data.distance_km)} route`
              : "No route yet"
          }
          icon={Fuel}
          badgeLabel="CALCULATED"
          badgeTone="amber"
        />
        <MetricCard
          label="Total Estimated"
          value={formatCurrency(totalEstimated)}
          subtext="Fuel + Food + Hotel + Misc"
          icon={Receipt}
          badgeLabel="ESTIMATE"
          badgeTone="amber"
        />
        <MetricCard
          label="Remaining Budget"
          value={formatCurrency(remainingBudget)}
          subtext={hasAnyActual ? "After logged actuals" : "After estimated total"}
          icon={Wallet}
          badgeLabel={remainingBudget >= 0 ? "WITHIN BUDGET" : "OVER BUDGET"}
          badgeTone={remainingBudget >= 0 ? "green" : "red"}
        />
        <MetricCard
          label="Utilization"
          value={utilizationPct != null ? `${utilizationPct.toFixed(1)}%` : "N/A"}
          subtext={hasAnyActual ? `Actual: ${formatCurrency(totalActual)}` : "Estimated share"}
          icon={Percent}
          badgeLabel={utilizationPct != null && utilizationPct > 100 ? "EXCEEDED" : "TRACKED"}
          badgeTone={utilizationPct != null && utilizationPct > 100 ? "red" : "teal"}
        />
      </div>

      {/* Visualizations */}
      <BudgetCharts
        items={categories}
        totalBudget={totalBudget}
        totalEstimated={totalEstimated}
        totalActual={totalActual}
        hasAnyActual={hasAnyActual}
      />

      {/* Budget Cap & Vehicle Cost Parameters */}
      <div className="grid grid-cols-1 gap-4 rounded-xl border border-slate-800 bg-navy-900/90 p-4 sm:grid-cols-3">
        <div>
          <label className="block text-xs font-medium uppercase tracking-wider text-slate-300">
            Total Budget (₹)
          </label>
          <input
            type="number"
            min="0"
            step="100"
            value={journeyForm.totalBudget}
            onChange={(e) =>
              setJourneyForm((p) => ({
                ...p,
                totalBudget: Math.max(0, Number(e.target.value) || 0),
              }))
            }
            className="mt-1.5 w-full rounded-lg border border-slate-700 bg-navy-950 px-3 py-2 font-mono text-sm text-slate-100 focus:border-teal-500 focus:outline-none"
          />
        </div>
        <div>
          <label className="block text-xs font-medium uppercase tracking-wider text-slate-300">
            Vehicle Mileage (km/unit)
          </label>
          <input
            type="number"
            min="0.5"
            step="0.5"
            value={journeyForm.mileage}
            onChange={(e) =>
              setJourneyForm((p) => ({
                ...p,
                mileage: Math.max(0, Number(e.target.value) || 0),
              }))
            }
            className="mt-1.5 w-full rounded-lg border border-slate-700 bg-navy-950 px-3 py-2 font-mono text-sm text-slate-100 focus:border-teal-500 focus:outline-none"
          />
        </div>
        <div>
          <label className="block text-xs font-medium uppercase tracking-wider text-slate-300">
            Fuel Price (₹/unit)
          </label>
          <input
            type="number"
            min="0"
            step="0.5"
            value={journeyForm.fuelPrice}
            onChange={(e) =>
              setJourneyForm((p) => ({
                ...p,
                fuelPrice: Math.max(0, Number(e.target.value) || 0),
              }))
            }
            className="mt-1.5 w-full rounded-lg border border-slate-700 bg-navy-950 px-3 py-2 font-mono text-sm text-slate-100 focus:border-teal-500 focus:outline-none"
          />
        </div>
      </div>

      {/* Category Cards */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        {categories.map((cat) => {
          const Icon = cat.icon;
          return (
            <div key={cat.key} className="rounded-xl border border-slate-800 bg-navy-900/90 p-5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Icon className="h-4 w-4 text-teal-400" />
                  <h3 className="text-sm font-semibold text-slate-100">{cat.label}</h3>
                </div>
                <StatusBadge
                  label={cat.isCalculated ? "CALCULATED ESTIMATE" : "USER ESTIMATE"}
                  tone={cat.isCalculated ? "amber" : "slate"}
                />
              </div>

              <p className="mt-1.5 text-xs text-slate-400">{cat.estimatedNote}</p>

              <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="block text-[11px] font-medium uppercase tracking-wider text-slate-400">
                    Estimated (₹)
                  </label>
                  {cat.isCalculated ? (
                    <div className="mt-1 rounded-lg border border-slate-800 bg-navy-950/70 px-3 py-2 font-mono text-sm text-amber-300">
                      {cat.estimated != null ? formatCurrency(cat.estimated) : "N/A (No route/mileage)"}
                    </div>
                  ) : (
                    <input
                      type="number"
                      min="0"
                      step="50"
                      value={budgetInputs[cat.estimatedKey]}
                      onChange={(e) =>
                        setBudgetInputs((prev) => ({
                          ...prev,
                          [cat.estimatedKey]: Math.max(0, Number(e.target.value) || 0),
                        }))
                      }
                      className="mt-1 w-full rounded-lg border border-slate-700 bg-navy-950 px-3 py-2 font-mono text-sm text-slate-100 focus:border-teal-500 focus:outline-none"
                    />
                  )}
                </div>

                <div>
                  <label className="block text-[11px] font-medium uppercase tracking-wider text-slate-400">
                    Actual Spent (₹)
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="10"
                    placeholder="Enter actual receipt"
                    value={cat.actualVal}
                    onChange={(e) =>
                      setBudgetInputs((prev) => ({
                        ...prev,
                        [cat.actualKey]: e.target.value,
                      }))
                    }
                    className="mt-1 w-full rounded-lg border border-slate-700 bg-navy-950 px-3 py-2 font-mono text-sm text-slate-100 placeholder-slate-600 focus:border-teal-500 focus:outline-none"
                  />
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
