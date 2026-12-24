/* PS5 port: the console's C library keeps the BSD rule that <malloc.h> is an
 * error. Programs written for Linux include it for malloc_usable_size().
 */
#ifndef PS5_PORT_MALLOC_H
#define PS5_PORT_MALLOC_H

#include <stdlib.h>
#include <malloc_np.h>

#endif
