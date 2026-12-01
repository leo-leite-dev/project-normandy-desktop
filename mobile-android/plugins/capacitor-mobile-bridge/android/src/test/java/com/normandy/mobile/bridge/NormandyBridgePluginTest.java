package com.normandy.mobile.bridge;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;

import org.junit.Test;

public final class NormandyBridgePluginTest {
    @Test
    public void acceptsPositiveSafeIntegersRepresentedByJsonNumberTypes() {
        assertEquals(Long.valueOf(2), NormandyBridgePlugin.positiveSafeInteger(Integer.valueOf(2)));
        assertEquals(Long.valueOf(3), NormandyBridgePlugin.positiveSafeInteger(Long.valueOf(3)));
        assertEquals(Long.valueOf(4), NormandyBridgePlugin.positiveSafeInteger(Double.valueOf(4.0)));
    }

    @Test
    public void rejectsValuesThatCannotRepresentAContextRevisionSafely() {
        assertNull(NormandyBridgePlugin.positiveSafeInteger(null));
        assertNull(NormandyBridgePlugin.positiveSafeInteger("5"));
        assertNull(NormandyBridgePlugin.positiveSafeInteger(Integer.valueOf(0)));
        assertNull(NormandyBridgePlugin.positiveSafeInteger(Double.valueOf(-1.0)));
        assertNull(NormandyBridgePlugin.positiveSafeInteger(Double.valueOf(1.5)));
        assertNull(NormandyBridgePlugin.positiveSafeInteger(Double.valueOf(Double.NaN)));
        assertNull(NormandyBridgePlugin.positiveSafeInteger(Double.valueOf(9_007_199_254_740_992d)));
    }
}
