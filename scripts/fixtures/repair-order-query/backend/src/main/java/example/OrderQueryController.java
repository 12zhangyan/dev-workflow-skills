package example;

import java.util.Arrays;
import java.util.List;

public final class OrderQueryController {
    private final List<String> orders = Arrays.asList("Alpha", "BETA", "aLPine", "v1.2", "v102");

    public List<String> query(String keyword) {
        return orders;
    }
}
