import { HttpError } from './httpError.js'
import { isDeepStrictEqual } from 'node:util'

const scale = 1_000_000n
const percentScale = 10_000n
const maximumSafeInteger = BigInt(Number.MAX_SAFE_INTEGER)

export const costingFormulas = [
  'Material cost = sum of each material quantity multiplied by its unit cost; each line is rounded half-up to the nearest paise.',
  'Labour cost = sum of each labour hour multiplied by its hourly rate; each line is rounded half-up to the nearest paise.',
  'Total production cost = material cost + labour cost + overhead cost.',
  'Cost per unit = total production cost divided by the linked order quantity; displayed to the nearest paise.',
  'Suggested selling price per unit = unrounded cost per unit multiplied by (1 + desired percentage / 100), rounded half-up to the nearest paise.',
  'Expected revenue = rounded suggested selling price per unit multiplied by order quantity.',
  'Expected profit = expected revenue - total production cost.',
  'Calculated profit margin = expected profit / expected revenue * 100; it is not defined when expected revenue is zero.',
]

function invalid(field) {
  throw new HttpError(400, `${field} is invalid.`, 'VALIDATION_ERROR')
}

function parseDecimal(value, field, { max, places = 6, allowZero = false }) {
  if (typeof value !== 'string') invalid(field)
  const match = value.match(/^(0|[1-9]\d*)(?:\.(\d+))?$/)
  if (!match || (match[2]?.length ?? 0) > places) invalid(field)
  const fraction = (match[2] ?? '').padEnd(places, '0')
  const scaled = BigInt(match[1]) * (10n ** BigInt(places)) + BigInt(fraction || '0')
  const maximum = BigInt(max) * (10n ** BigInt(places))
  if (scaled > maximum || (!allowZero && scaled === 0n)) invalid(field)
  const normalizedFraction = fraction.replace(/0+$/, '')
  return {
    scaled,
    normalized: normalizedFraction ? `${match[1]}.${normalizedFraction}` : match[1],
  }
}

function safeNumber(value, field) {
  if (value < 0n || value > maximumSafeInteger) invalid(field)
  return Number(value)
}

function roundHalfUp(numerator, denominator) {
  if (denominator <= 0n) invalid('Calculation')
  return (numerator + denominator / 2n) / denominator
}

function positiveSafeInteger(value, field, { allowZero = false } = {}) {
  if (
    !Number.isSafeInteger(value)
    || value < (allowZero ? 0 : 1)
  ) invalid(field)
  return value
}

function nonEmptyArray(value, field) {
  if (!Array.isArray(value) || value.length === 0 || value.length > 500) invalid(field)
  return value
}

function marginPercent(value) {
  if (typeof value !== 'string') invalid('Desired profit percentage')
  const match = value.match(/^(0|[1-9]\d*)(?:\.(\d{1,2}))?$/)
  if (!match) invalid('Desired profit percentage')
  const whole = BigInt(match[1])
  const fractional = BigInt((match[2] ?? '').padEnd(2, '0') || '0')
  const basisPoints = whole * 100n + fractional
  if (basisPoints > 100_000n) invalid('Desired profit percentage')
  return {
    basisPoints,
    normalized: fractional === 0n ? whole.toString() : `${whole}.${fractional.toString().padStart(2, '0').replace(/0+$/, '')}`,
  }
}

export function calculateCosting({
  quantity,
  materials: rawMaterials,
  labour: rawLabour,
  overheads: rawOverheads,
  desiredProfitMarginPercent,
  currency,
}) {
  positiveSafeInteger(quantity, 'Order quantity')
  if (currency !== 'INR') invalid('Currency')

  const materials = nonEmptyArray(rawMaterials, 'Materials').map((line) => {
    const item = typeof line.item === 'string' ? line.item.trim() : ''
    const unit = typeof line.unit === 'string' ? line.unit.trim() : ''
    if (!item || item.length > 200 || !unit || unit.length > 80) invalid('Material details')
    const amount = positiveSafeInteger(line.unitCostMinor, 'Material unit cost', { allowZero: true })
    const parsedQuantity = parseDecimal(line.quantity, 'Material quantity', { max: 1_000_000 })
    const lineCostMinor = roundHalfUp(parsedQuantity.scaled * BigInt(amount), scale)
    return {
      item,
      unit,
      quantity: parsedQuantity.normalized,
      unitCostMinor: amount,
      lineCostMinor: safeNumber(lineCostMinor, 'Material total'),
    }
  })

  const labour = nonEmptyArray(rawLabour, 'Labour').map((line) => {
    const description = typeof line.description === 'string' ? line.description.trim() : ''
    if (!description || description.length > 200) invalid('Labour description')
    const rate = positiveSafeInteger(line.hourlyRateMinor, 'Hourly rate', { allowZero: true })
    const parsedHours = parseDecimal(line.hours, 'Labour hours', { max: 10_000 })
    const lineCostMinor = roundHalfUp(parsedHours.scaled * BigInt(rate), scale)
    return {
      description,
      hours: parsedHours.normalized,
      hourlyRateMinor: rate,
      lineCostMinor: safeNumber(lineCostMinor, 'Labour total'),
    }
  })

  const overheads = nonEmptyArray(rawOverheads, 'Overhead costs').map((line) => {
    const description = typeof line.description === 'string' ? line.description.trim() : ''
    if (!description || description.length > 200) invalid('Overhead description')
    return {
      description,
      costMinor: positiveSafeInteger(line.costMinor, 'Overhead amount', { allowZero: true }),
    }
  })

  const margin = marginPercent(desiredProfitMarginPercent)
  const materialCost = materials.reduce((sum, line) => sum + BigInt(line.lineCostMinor), 0n)
  const labourCost = labour.reduce((sum, line) => sum + BigInt(line.lineCostMinor), 0n)
  const overheadCost = overheads.reduce((sum, line) => sum + BigInt(line.costMinor), 0n)
  const totalCost = materialCost + labourCost + overheadCost
  const quantityBigInt = BigInt(quantity)
  const costPerUnit = roundHalfUp(totalCost, quantityBigInt)
  const sellingPricePerUnit = roundHalfUp(
    totalCost * (percentScale + margin.basisPoints),
    quantityBigInt * percentScale,
  )
  const revenue = sellingPricePerUnit * quantityBigInt
  const profit = revenue - totalCost
  const profitMarginPercent = revenue === 0n
    ? null
    : (() => {
      const hundredths = roundHalfUp(profit * 10_000n, revenue)
      const whole = hundredths / 100n
      const fraction = (hundredths % 100n).toString().padStart(2, '0')
      return `${whole}.${fraction}`
    })()

  return {
    quantity,
    currency,
    materials,
    labour,
    overheads,
    desiredProfitMarginPercent: margin.normalized,
    calculations: {
      materialCostMinor: safeNumber(materialCost, 'Material total'),
      labourCostMinor: safeNumber(labourCost, 'Labour total'),
      overheadCostMinor: safeNumber(overheadCost, 'Overhead total'),
      totalProductionCostMinor: safeNumber(totalCost, 'Total production cost'),
      costPerUnitMinor: safeNumber(costPerUnit, 'Cost per unit'),
      suggestedSellingPricePerUnitMinor: safeNumber(sellingPricePerUnit, 'Suggested selling price'),
      expectedTotalRevenueMinor: safeNumber(revenue, 'Expected revenue'),
      expectedProfitMinor: safeNumber(profit, 'Expected profit'),
      profitMarginPercent,
      roundingRule: 'INR amounts use paise; line costs and per-unit selling prices are rounded half-up to the nearest paise.',
    },
    formulas: costingFormulas,
  }
}

export function costingMatches(expected, submitted) {
  return isDeepStrictEqual(expected, submitted)
}
