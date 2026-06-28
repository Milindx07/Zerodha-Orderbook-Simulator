import { MarketTick, Order, PortfolioSummary, Position, ProductType } from "@orderbook/shared";

interface PositionState {
  token: number;
  tradingsymbol: string;
  exchange: "NSE" | "BSE";
  product: ProductType;
  quantity: number;
  averagePrice: number;
  lastPrice: number;
  dayChangePct: number;
}

const keyFor = (token: number, product: ProductType) => `${token}:${product}`;

export class PositionBook {
  private positions = new Map<string, PositionState>();
  private realizedPnl = 0;
  private ordersToday = 0;
  private baseEquity = 1500000;

  reset() {
    this.positions.clear();
    this.realizedPnl = 0;
    this.ordersToday = 0;
  }

  applyTick(tick: MarketTick) {
    for (const position of this.positions.values()) {
      if (position.token === tick.token) {
        position.lastPrice = tick.lastPrice;
        position.dayChangePct = tick.changePct;
      }
    }
  }

  applyOrder(order: Order) {
    if (!["COMPLETE", "PARTIAL"].includes(order.status) || order.filledQuantity <= 0) return;
    this.ordersToday += 1;

    const key = keyFor(order.token, order.product);
    const existing = this.positions.get(key) ?? {
      token: order.token,
      tradingsymbol: order.tradingsymbol,
      exchange: order.exchange,
      product: order.product,
      quantity: 0,
      averagePrice: 0,
      lastPrice: order.averagePrice,
      dayChangePct: 0
    };

    const signedQuantity = order.transactionType === "BUY" ? order.filledQuantity : -order.filledQuantity;
    const nextQuantity = existing.quantity + signedQuantity;

    if (existing.quantity !== 0 && Math.sign(existing.quantity) !== Math.sign(nextQuantity)) {
      const closingQuantity = Math.min(Math.abs(existing.quantity), Math.abs(signedQuantity));
      const pnlPerShare =
        order.transactionType === "SELL"
          ? order.averagePrice - existing.averagePrice
          : existing.averagePrice - order.averagePrice;
      this.realizedPnl += closingQuantity * pnlPerShare;
    }

    if (nextQuantity === 0) {
      existing.quantity = 0;
      existing.averagePrice = 0;
    } else if (Math.sign(existing.quantity) === Math.sign(signedQuantity) || existing.quantity === 0) {
      const existingCost = Math.abs(existing.quantity) * existing.averagePrice;
      const tradeCost = Math.abs(signedQuantity) * order.averagePrice;
      existing.averagePrice = (existingCost + tradeCost) / Math.abs(nextQuantity);
      existing.quantity = nextQuantity;
    } else {
      existing.quantity = nextQuantity;
    }

    existing.lastPrice = order.averagePrice;
    this.positions.set(key, existing);
  }

  list(): Position[] {
    return Array.from(this.positions.values())
      .filter((position) => position.quantity !== 0)
      .map((position) => ({
        token: position.token,
        tradingsymbol: position.tradingsymbol,
        exchange: position.exchange,
        product: position.product,
        quantity: position.quantity,
        averagePrice: Number(position.averagePrice.toFixed(2)),
        lastPrice: Number(position.lastPrice.toFixed(2)),
        pnl: Number(((position.lastPrice - position.averagePrice) * position.quantity).toFixed(2)),
        dayChangePct: Number(position.dayChangePct.toFixed(2))
      }));
  }

  summary(): PortfolioSummary {
    const positions = this.list();
    const unrealizedPnl = positions.reduce((sum, position) => sum + position.pnl, 0);
    const usedMargin = positions.reduce(
      (sum, position) => sum + Math.abs(position.quantity * position.lastPrice) * (position.product === "MIS" ? 0.2 : 1),
      0
    );

    return {
      equity: Number((this.baseEquity + this.realizedPnl + unrealizedPnl).toFixed(2)),
      usedMargin: Number(usedMargin.toFixed(2)),
      availableMargin: Number((this.baseEquity - usedMargin).toFixed(2)),
      realizedPnl: Number(this.realizedPnl.toFixed(2)),
      unrealizedPnl: Number(unrealizedPnl.toFixed(2)),
      ordersToday: this.ordersToday
    };
  }
}
