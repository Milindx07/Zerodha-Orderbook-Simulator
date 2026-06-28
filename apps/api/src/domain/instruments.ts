import { Instrument, MarketDepth, MarketTick, roundToTick } from "@orderbook/shared";
import { nanoid } from "nanoid";

export const instruments: Instrument[] = [
  {
    token: 256265,
    tradingsymbol: "NIFTY 50",
    name: "Nifty 50 Index",
    exchange: "NSE",
    segment: "INDEX",
    lotSize: 50,
    tickSize: 0.05,
    lastPrice: 24782.1,
    dayOpen: 24681.2,
    referenceVolatility: 0.0019
  },
  {
    token: 260105,
    tradingsymbol: "NIFTY BANK",
    name: "Nifty Bank Index",
    exchange: "NSE",
    segment: "INDEX",
    lotSize: 15,
    tickSize: 0.05,
    lastPrice: 53264.75,
    dayOpen: 52984.4,
    referenceVolatility: 0.0026
  },
  {
    token: 738561,
    tradingsymbol: "RELIANCE",
    name: "Reliance Industries",
    exchange: "NSE",
    segment: "EQ",
    lotSize: 1,
    tickSize: 0.05,
    lastPrice: 2892.4,
    dayOpen: 2871.6,
    referenceVolatility: 0.0034
  },
  {
    token: 341249,
    tradingsymbol: "HDFCBANK",
    name: "HDFC Bank",
    exchange: "NSE",
    segment: "EQ",
    lotSize: 1,
    tickSize: 0.05,
    lastPrice: 1694.25,
    dayOpen: 1682.9,
    referenceVolatility: 0.0029
  },
  {
    token: 408065,
    tradingsymbol: "INFY",
    name: "Infosys",
    exchange: "NSE",
    segment: "EQ",
    lotSize: 1,
    tickSize: 0.05,
    lastPrice: 1488.35,
    dayOpen: 1496.1,
    referenceVolatility: 0.0038
  },
  {
    token: 2953217,
    tradingsymbol: "TCS",
    name: "Tata Consultancy Services",
    exchange: "NSE",
    segment: "EQ",
    lotSize: 1,
    tickSize: 0.05,
    lastPrice: 3878.8,
    dayOpen: 3861.2,
    referenceVolatility: 0.0025
  },
  {
    token: 779521,
    tradingsymbol: "SBIN",
    name: "State Bank of India",
    exchange: "NSE",
    segment: "EQ",
    lotSize: 1,
    tickSize: 0.05,
    lastPrice: 828.2,
    dayOpen: 819.1,
    referenceVolatility: 0.0042
  },
  {
    token: 424961,
    tradingsymbol: "ITC",
    name: "ITC",
    exchange: "NSE",
    segment: "EQ",
    lotSize: 1,
    tickSize: 0.05,
    lastPrice: 438.15,
    dayOpen: 436.8,
    referenceVolatility: 0.0022
  }
];

export const instrumentByToken = new Map(instruments.map((instrument) => [instrument.token, instrument]));

const randomBetween = (min: number, max: number) => min + Math.random() * (max - min);

export const buildDepth = (lastPrice: number, tickSize: number): MarketDepth => {
  const buy = Array.from({ length: 5 }, (_, index) => {
    const price = roundToTick(lastPrice - tickSize * (index + 1) * randomBetween(1, 4), tickSize);
    return {
      price,
      quantity: Math.floor(randomBetween(80, 4000)),
      orders: Math.floor(randomBetween(2, 38))
    };
  });

  const sell = Array.from({ length: 5 }, (_, index) => {
    const price = roundToTick(lastPrice + tickSize * (index + 1) * randomBetween(1, 4), tickSize);
    return {
      price,
      quantity: Math.floor(randomBetween(80, 4000)),
      orders: Math.floor(randomBetween(2, 38))
    };
  });

  return { buy, sell };
};

export const initialTickFor = (instrument: Instrument, sequence: number): MarketTick => {
  const now = new Date().toISOString();
  return {
    id: nanoid(16),
    token: instrument.token,
    tradingsymbol: instrument.tradingsymbol,
    exchange: instrument.exchange,
    lastPrice: instrument.lastPrice,
    changePct: ((instrument.lastPrice - instrument.dayOpen) / instrument.dayOpen) * 100,
    volume: Math.floor(randomBetween(100000, 9000000)),
    high: Math.max(instrument.lastPrice, instrument.dayOpen),
    low: Math.min(instrument.lastPrice, instrument.dayOpen),
    open: instrument.dayOpen,
    close: instrument.dayOpen,
    depth: buildDepth(instrument.lastPrice, instrument.tickSize),
    exchangeTimestamp: now,
    processedAtNs: process.hrtime.bigint().toString(),
    sequence
  };
};
