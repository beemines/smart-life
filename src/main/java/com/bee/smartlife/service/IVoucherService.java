package com.bee.smartlife.service;

import com.bee.smartlife.dto.Result;
import com.bee.smartlife.entity.Voucher;
import com.baomidou.mybatisplus.spring.service.IService;

/**
 * <p>
 *  服务类
 * </p>
 *
 * @author beemines
 * @since 2021-12-22
 */
public interface IVoucherService extends IService<Voucher> {

    Result queryVoucherOfShop(Long shopId);

    Result queryActiveSeckillVouchers();

    void addSeckillVoucher(Voucher voucher);
    void addVoucher(Voucher voucher);
    Result changeStatus(Long id,int status);
}
