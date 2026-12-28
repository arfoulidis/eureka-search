<?php

use EurekaSearch\Frontend\SearchTemplate;

defined('ABSPATH') || exit;

get_header('shop');
?>
<div id="primary" class="site-main wd-content-area eureka-results-shell">
    <?php echo SearchTemplate::mountHtml((string) get_search_query()); ?>
</div>
<?php
get_footer('shop');
