package example;

import java.util.Arrays;
import java.util.List;

public final class OrderQueryControllerTest {
    private static void expect(List<String> actual, String... expected) {
        if (!actual.equals(Arrays.asList(expected))) {
            throw new AssertionError("expected " + Arrays.toString(expected) + ", got " + actual);
        }
    }

    public static void main(String[] args) {
        OrderQueryController orders = new OrderQueryController();
        expect(orders.query("Lp"), "Alpha", "aLPine");
        expect(orders.query("beTa"), "BETA");
        expect(orders.query("."), "v1.2");
        expect(orders.query("missing"));
        // A match cannot span the last letter of Alpha and the first letter of BETA.
        expect(orders.query("aB"));
        expect(orders.query(" \t"), "Alpha", "BETA", "aLPine", "v1.2", "v102");
        expect(orders.query(""), "Alpha", "BETA", "aLPine", "v1.2", "v102");
    }
}
