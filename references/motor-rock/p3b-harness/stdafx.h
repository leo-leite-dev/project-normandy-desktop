#pragma once

#include <algorithm>
#include <array>
#include <cassert>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <fstream>
#include <iomanip>
#include <iostream>
#include <limits>
#include <sstream>
#include <stdexcept>
#include <string>
#include <vector>

namespace lsl {
class Error : public std::runtime_error {
public:
    using std::runtime_error::runtime_error;
};

template <class T>
class IOResource {
public:
    using Resource = T;
    virtual ~IOResource() = default;
    virtual void LoadFromStream(Resource&, std::istream&) = 0;
    virtual void SaveToStream(const Resource&, std::ostream&) = 0;
};
}

#define LSL_ASSERT(expression) assert(expression)
