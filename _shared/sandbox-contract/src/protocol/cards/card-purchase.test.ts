import { cardLimitMinor, cardPageAllowed, currencyExponent, decimalToMinor, formatMoney, luhnValid, maskCardNumbers, merchantHostOf, minorToDecimal } from "./card-purchase.js";

it("reads a decimal amount in the currency's own minor unit", () => {
    expect(decimalToMinor("23.40", "eur")).toEqual({ minor: 2340 });
    expect(decimalToMinor("23.4", "EUR")).toEqual({ minor: 2340 });
    expect(decimalToMinor("23", "usd")).toEqual({ minor: 2300 });
    expect(decimalToMinor("500", "jpy")).toEqual({ minor: 500 });
    expect(decimalToMinor("1.234", "kwd")).toEqual({ minor: 1234 });
    expect(currencyExponent("JPY")).toBe(0);
});

it("refuses an amount it would have to round, or one that is nothing", () => {
    expect(decimalToMinor("23.405", "eur")).toHaveProperty("refusal");
    expect(decimalToMinor("5.5", "jpy")).toHaveProperty("refusal");
    expect(decimalToMinor("0", "usd")).toHaveProperty("refusal");
    expect(decimalToMinor("1e3", "usd")).toHaveProperty("refusal");
    expect(decimalToMinor("-3", "usd")).toHaveProperty("refusal");
    expect(decimalToMinor("1000000000", "usd")).toHaveProperty("refusal");
});

it("writes minor units back as a person reads them", () => {
    expect(minorToDecimal(2340, "eur")).toBe("23.40");
    expect(minorToDecimal(5, "usd")).toBe("0.05");
    expect(minorToDecimal(500, "jpy")).toBe("500");
    expect(formatMoney(1234, "kwd")).toBe("1.234 KWD");
});

it("adds the buffer rounded up, and never more than its ceiling", () => {
    expect(cardLimitMinor(1000, 2)).toBe(1020);
    expect(cardLimitMinor(999, 2)).toBe(1019);
    expect(cardLimitMinor(1000, 0)).toBe(1000);
    expect(cardLimitMinor(1000, 90)).toBe(1200);
});

it("binds a card only to an https merchant host", () => {
    expect(merchantHostOf("https://Shop.Example.com./checkout?x=1")).toEqual({ host: "shop.example.com", origin: "https://shop.example.com" });
    expect(merchantHostOf("http://shop.example.com/")).toHaveProperty("refusal");
    expect(merchantHostOf("https://user:pw@shop.example.com/")).toHaveProperty("refusal");
    expect(merchantHostOf("https://10.0.0.1/")).toHaveProperty("refusal");
    expect(merchantHostOf("https://localhost/")).toHaveProperty("refusal");
    expect(merchantHostOf("not a url")).toHaveProperty("refusal");
});

it("lets a card's details onto a page of the merchant's host or its subdomains, over https only", () => {
    expect(cardPageAllowed("shop.example.com", "https://shop.example.com/pay")).toBe(true);
    expect(cardPageAllowed("shop.example.com", "https://checkout.shop.example.com/pay")).toBe(true);
    expect(cardPageAllowed("shop.example.com", "http://shop.example.com/pay")).toBe(false);
    expect(cardPageAllowed("shop.example.com", "https://shop.example.com.evil.net/pay")).toBe(false);
    expect(cardPageAllowed("shop.example.com", "https://notshop.example.com/pay")).toBe(false);
    expect(cardPageAllowed("shop.example.com", "about:blank")).toBe(false);
});

it("masks a card number however a form spaces it, and leaves other long numbers", () => {
    expect(maskCardNumbers("card 4242424242424242 ok")).toBe("card *** ok");
    expect(maskCardNumbers("4242 4242 4242 4242")).toBe("***");
    expect(maskCardNumbers('{"number":"4000-0566-5566-5556"}')).toBe('{"number":"***"}');
    expect(maskCardNumbers("amex 3782 822463 10005", true)).toBe("amex ***0005");
    // Not Luhn-valid, an epoch-ms timestamp, a short number.
    expect(maskCardNumbers("4242424242424241")).toBe("4242424242424241");
    expect(maskCardNumbers("at 1797864511482")).toBe("at 1797864511482");
    expect(maskCardNumbers("order 424242")).toBe("order 424242");
    expect(luhnValid("79927398713")).toBe(true);
});
